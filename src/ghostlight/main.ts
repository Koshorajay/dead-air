// Ghostlight: the receiver. Listens through the microphone for DEAD AIR broadcasts,
// reassembles the frames, checks the seal and shows the bulletin in the phone's own
// language, with personal guidance. No network needed after the first load.
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/600.css';
import '../shared/ui/base.css';
import './ghostlight.css';

import { buildBroadcast, playSamples, speak } from '../shared/audio';
import { decodeBulletin, encodeBulletin, encodeSignedPart, isExpired, type Bulletin, type DecodedBulletin, type Place } from '../shared/bulletin';
import { fromHex, toHex } from '../shared/bytes';
import { crc16 } from '../shared/crc';
import { createCollector } from './collector';
import { createEchoPanel } from './echo-panel';
import { Reassembler, parseFrame, splitIntoFrames, type FrameProgress } from '../shared/frames';
import { bearing, cardinal, centroid, distance, distanceToPolygon, formatDistance, pointInPolygon, walkMinutes, type LatLon } from '../shared/geo';
import { Modem } from '../shared/ggwave';
import {
  LANGUAGES, PLACE, detectLang, formatAgo, formatTime, hazardIcon, hazardName, isLang, langInfo, messageText, phraseDef,
  placeIcon, placeTypeName, severityName, t, type Lang,
} from '../shared/i18n';
import { icon } from '../shared/icons';
import { demoBulletin } from '../shared/scenario';
import { DEMO_SECRET_KEY_HEX, checkSeal, signBytes, type SealStatus } from '../shared/seal';
import { $, esc, store, toast } from '../shared/ui/dom';
import { renderRadar } from '../shared/ui/radar';
import { StaticNoise, Waterfall } from '../shared/ui/visuals';

type Via = 'radio' | 'recording' | 'practice';
const VIA_KEY = { radio: 'gl_via_radio', recording: 'gl_via_recording', practice: 'gl_via_practice' } as const;

interface Received {
  tag: number;
  bytes: Uint8Array;
  frames: Uint8Array[];
  decoded: DecodedBulletin;
  seal: SealStatus;
  receivedAt: number;
  via: Via;
}

/** Used only when the phone's location is unavailable for a practice broadcast. */
const FALLBACK_CENTER: LatLon = [35.5951, -82.5515];

const S = {
  lang: initialLang(),
  listening: false,
  busy: '' as '' | 'practice' | 'relay',
  speaking: false,
  progress: null as FrameProgress | null,
  lastFrameAt: 0,
  current: null as Received | null,
  pos: null as LatLon | null,
  posState: 'idle' as 'idle' | 'asking' | 'ok' | 'unavailable',
  previewInside: false,
  heading: null as number | null,
  compassOn: false,
  targetType: PLACE.SHELTER as number,
};

function initialLang(): Lang {
  const saved = store.get<string>('gl.lang', '');
  return isLang(saved) ? saved : detectLang();
}

// ---------------------------------------------------------------- shell

const FLAME_SVG = `<svg viewBox="0 0 46 64" aria-hidden="true"><defs><radialGradient id="flameGrad" cx="50%" cy="68%" r="60%">
<stop offset="0" stop-color="#ffffff"/><stop offset=".32" stop-color="#ffeab0"/><stop offset=".68" stop-color="#ffbf4d"/>
<stop offset="1" stop-color="#ff7a1a" stop-opacity="0"/></radialGradient></defs>
<path d="M23 2 C30 18 40 27 38 43 C36.5 55 30 62 23 62 C16 62 9.5 55 8 43 C6 27 16 18 23 2 Z" fill="url(#flameGrad)"/></svg>`;

$('#app').innerHTML = `
<div class="gl-wrap">
  <header class="gl-top">
    <div class="brand"><span class="wick" aria-hidden="true"></span>Ghostlight <small>by DEAD AIR</small></div>
    <button class="chip" id="langBtn" aria-haspopup="dialog">${icon('Languages', 16)} <span id="langName"></span></button>
  </header>
  <main>
    <section id="listen" class="listen">
      <div class="orb" id="orb" aria-hidden="true"></div>
      <div class="scope"><canvas id="scope" aria-hidden="true"></canvas><span class="scope-label" id="scopeLabel"></span><span class="scope-state" id="scopeState"></span></div>
      <div class="candles" id="candles" aria-hidden="true"></div>
      <p class="status" id="status" aria-live="polite"></p>
      <div id="listenButtons"></div>
      <div class="alt" id="altButtons"></div>
      <p class="note">${icon('WifiOff', 14)} <span id="offlineNote"></span></p>
    </section>
    <section id="bulletin" class="bulletin hidden" aria-live="polite"></section>
  </main>
</div>
<dialog id="langDialog" aria-labelledby="langTitle">
  <div class="dialog-body">
    <h2 id="langTitle">${icon('Languages', 18)} <span id="langTitleText"></span></h2>
    <div class="lang-list" id="langList"></div>
    <p style="margin:14px 0 0;text-align:right"><button class="btn btn-ghost" id="langClose"></button></p>
  </div>
</dialog>
<input type="file" id="fileInput" accept="audio/*,.wav,.mp3,.m4a,.ogg,.webm" class="hidden" />`;

const waterfall = new Waterfall($('#scope') as HTMLCanvasElement);
const noise = new StaticNoise($('#noise') as HTMLCanvasElement, 0.9);

// ---------------------------------------------------------------- audio plumbing

let ctx: AudioContext | null = null;
let outAnalyser: AnalyserNode | null = null;
let micStream: MediaStream | null = null;
let micNodes: AudioNode[] = [];
let rxModem: Modem | null = null;
let rxPaused = false;
const txModems = new Map<number, Promise<Modem>>();

async function ensureAudio(): Promise<AudioContext> {
  if (!ctx) {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AC();
    outAnalyser = ctx.createAnalyser();
    outAnalyser.fftSize = 2048;
    outAnalyser.smoothingTimeConstant = 0.15;
    outAnalyser.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') await ctx.resume();
  return ctx;
}

function txModem(sampleRate: number): Promise<Modem> {
  if (!txModems.has(sampleRate)) txModems.set(sampleRate, Modem.create(sampleRate));
  return txModems.get(sampleRate)!;
}

async function startListening(): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia) {
    toast(t('toast_no_mic', S.lang));
    return;
  }
  try {
    const ac = await ensureAudio();
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const src = ac.createMediaStreamSource(micStream);
    const analyser = ac.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.15;
    const proc = ac.createScriptProcessor(1024, 1, 1);
    const mute = ac.createGain();
    mute.gain.value = 0;
    src.connect(analyser);
    src.connect(proc);
    proc.connect(mute);
    mute.connect(ac.destination);
    if (!rxModem || rxModem.sampleRate !== ac.sampleRate) rxModem = await Modem.create(ac.sampleRate);
    proc.onaudioprocess = (ev) => {
      if (rxPaused) return; // we are sending a check-in: do not decode our own speaker
      const payload = rxModem!.decode(ev.inputBuffer.getChannelData(0));
      if (payload) void onPayload(payload, 'radio');
    };
    micNodes = [src, analyser, proc, mute];
    S.listening = true;
    waterfall.setSource(analyser);
    waterfall.start();
    void keepAwake(true);
    updateListen();
  } catch (err) {
    const denied = err instanceof DOMException && err.name === 'NotAllowedError';
    toast(t(denied ? 'toast_mic_denied' : 'toast_mic_failed', S.lang));
  }
}

function stopListening(): void {
  micStream?.getTracks().forEach((track) => track.stop());
  micStream = null;
  for (const n of micNodes) {
    try {
      n.disconnect();
    } catch {
      /* already disconnected */
    }
  }
  micNodes = [];
  S.listening = false;
  waterfall.setSource(null);
  void keepAwake(false);
  updateListen();
}

let wakeLock: { release(): Promise<void> } | null = null;
async function keepAwake(on: boolean): Promise<void> {
  try {
    const wl = (navigator as unknown as { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
    if (on && wl) wakeLock = await wl.request('screen');
    if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    /* wake lock is a nicety */
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.listening) void keepAwake(true);
});

// ---------------------------------------------------------------- receiving

const reassembler = new Reassembler();

// ---------------------------------------------------------------- Echo (check-ins)

const echoPanel = createEchoPanel({
  lang: () => S.lang,
  bulletin: () => (S.current ? { tag: S.current.tag, issuedAt: S.current.decoded.bulletin.issuedAt, drill: S.current.decoded.bulletin.drill } : null),
  position: () => S.pos,
  locate: () => quickLocate(),
  audio: async () => {
    const ac = await ensureAudio();
    return { ctx: ac, modem: await txModem(ac.sampleRate), out: outAnalyser ?? undefined };
  },
  muteListening: (on) => {
    rxPaused = on;
  },
});

const collector = createCollector({
  lang: () => S.lang,
  ensureListening: async () => {
    if (!S.listening) await startListening();
  },
});
$('main').append(collector.root);
collector.render();
const framesByTag = new Map<number, Uint8Array[]>();

async function onPayload(raw: Uint8Array, via: Via): Promise<void> {
  collector.handle(raw); // Echo packets from other phones; ignores bulletin frames
  const frame = parseFrame(raw);
  if (!frame) return;
  const progress = reassembler.push(raw);
  if (!progress) return;
  const list = framesByTag.get(progress.tag) ?? new Array<Uint8Array>(progress.total);
  list[frame.index] = raw;
  framesByTag.set(progress.tag, list);
  S.progress = progress;
  S.lastFrameAt = Date.now();
  if (progress.isNew) navigator.vibrate?.(20);
  updateListen();
  if (!progress.complete) return;

  if (S.current?.tag === progress.tag && !$('#bulletin').classList.contains('hidden')) {
    toast(t('toast_same_bulletin', S.lang));
    return;
  }
  try {
    const decoded = decodeBulletin(progress.complete);
    const seal = await checkSeal(decoded);
    S.current = { tag: progress.tag, bytes: progress.complete, frames: list.slice(), decoded, seal, receivedAt: Date.now(), via };
    S.previewInside = false;
    saveLast();
    setTimeout(() => {
      S.progress = null;
      showBulletin(true);
    }, 650);
  } catch {
    toast(t('toast_damaged', S.lang));
  }
}

/** Decode audio samples in step with playback, so candles light as the sound plays. */
function feedInSync(rx: Modem, samples: Float32Array, sr: number, ac: AudioContext, startedAt: number, onData: (p: Uint8Array) => void): Promise<void> {
  return new Promise((resolve) => {
    const chunk = 1024;
    let fed = 0;
    const step = () => {
      const until = Math.min(samples.length, Math.floor((ac.currentTime - startedAt) * sr));
      while (fed + chunk <= until) {
        const res = rx.decode(samples.subarray(fed, fed + chunk));
        fed += chunk;
        if (res) onData(res);
      }
      if (until >= samples.length) {
        const pad = new Float32Array(chunk);
        pad.set(samples.subarray(fed));
        for (let i = 0; i < 60; i++) {
          const res = rx.decode(i === 0 ? pad : new Float32Array(chunk));
          if (res) onData(res);
        }
        resolve();
        return;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

function quickLocate(timeout = 6000): Promise<LatLon | null> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        S.pos = [p.coords.latitude, p.coords.longitude];
        S.posState = 'ok';
        resolve(S.pos);
      },
      () => resolve(null),
      { enableHighAccuracy: false, timeout, maximumAge: 300000 },
    );
  });
}

async function practice(): Promise<void> {
  if (S.busy) return;
  const wasListening = S.listening;
  if (wasListening) stopListening();
  S.busy = 'practice';
  S.progress = null;
  updateListen();
  try {
    const ac = await ensureAudio();
    const center = S.pos ?? (await quickLocate()) ?? FALLBACK_CENTER;
    const bulletin = demoBulletin(center, Date.now(), Math.floor(Date.now() / 60000) & 0xffff);
    const sig = await signBytes(encodeSignedPart(bulletin, true), DEMO_SECRET_KEY_HEX);
    const frames = splitIntoFrames(encodeBulletin(bulletin, sig));
    const tx = await txModem(ac.sampleRate);
    const audio = buildBroadcast(tx, frames, 'fast');
    const rx = await Modem.create(audio.sampleRate);
    waterfall.setSource(outAnalyser);
    waterfall.start();
    const playback = playSamples(ac, audio.samples, audio.sampleRate, outAnalyser!);
    await feedInSync(rx, audio.samples, audio.sampleRate, ac, playback.startedAt, (p) => void onPayload(p, 'practice'));
    await playback.done;
  } catch (err) {
    toast(t('toast_practice_failed', S.lang, { error: (err as Error).message }));
  } finally {
    S.busy = '';
    if (!S.listening) waterfall.setSource(null);
    updateListen();
    if (wasListening) await startListening();
  }
}

async function decodeFile(file: File): Promise<void> {
  try {
    toast(t('toast_reading', S.lang));
    const ac = await ensureAudio();
    const buffer = await ac.decodeAudioData(await file.arrayBuffer());
    const rx = await Modem.create(buffer.sampleRate);
    const payloads = rx.decodeAll(buffer.getChannelData(0));
    if (!payloads.length) {
      toast(t('toast_no_signal', S.lang));
      return;
    }
    for (const p of payloads) await onPayload(p, 'recording');
    if (S.progress && !S.progress.complete) toast(t('toast_got_pieces', S.lang, { n: S.progress.count, total: S.progress.total }));
  } catch {
    toast(t('toast_bad_audio', S.lang));
  }
}

async function passItOn(): Promise<void> {
  if (!S.current || S.busy) return;
  const wasListening = S.listening;
  if (wasListening) stopListening();
  try {
    const ac = await ensureAudio();
    const tx = await txModem(ac.sampleRate);
    const audio = buildBroadcast(tx, S.current.frames, 'fast');
    S.busy = 'relay';
    renderActions();
    toast(t('toast_passing_on', S.lang));
    await playSamples(ac, audio.samples, audio.sampleRate, outAnalyser!).done;
  } catch (err) {
    toast(t('toast_pass_failed', S.lang, { error: (err as Error).message }));
  } finally {
    S.busy = '';
    renderActions();
    if (wasListening) await startListening();
  }
}

// ---------------------------------------------------------------- persistence

function saveLast(): void {
  const r = S.current;
  if (!r) return;
  store.set('gl.last', { bytes: toHex(r.bytes), frames: r.frames.map(toHex), receivedAt: r.receivedAt, via: r.via });
}

async function loadLast(): Promise<void> {
  const saved = store.get<{ bytes: string; frames: string[]; receivedAt: number; via: Via } | null>('gl.last', null);
  if (!saved) return;
  try {
    const bytes = fromHex(saved.bytes);
    const decoded = decodeBulletin(bytes);
    const seal = await checkSeal(decoded);
    S.current = { tag: crc16(bytes), bytes, frames: saved.frames.map(fromHex), decoded, seal, receivedAt: saved.receivedAt, via: saved.via };
    updateListen();
  } catch {
    /* ignore a stale or corrupt saved bulletin */
  }
}

// ---------------------------------------------------------------- location & compass

let watchId: number | null = null;

function ensureLocation(): void {
  if (watchId !== null) return;
  if (!('geolocation' in navigator)) {
    S.posState = 'unavailable';
    return;
  }
  if (S.posState !== 'ok') S.posState = 'asking';
  watchId = navigator.geolocation.watchPosition(
    (p) => {
      const first = S.posState !== 'ok';
      S.pos = [p.coords.latitude, p.coords.longitude];
      S.posState = 'ok';
      refreshLive(first);
    },
    () => {
      S.posState = 'unavailable';
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      watchId = null;
      refreshLive(true);
    },
    { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 },
  );
}

async function enableCompass(): Promise<void> {
  if (S.compassOn) return;
  const DOE = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
  try {
    if (typeof DOE?.requestPermission === 'function' && (await DOE.requestPermission()) !== 'granted') {
      toast(t('toast_compass_denied', S.lang));
      return;
    }
  } catch {
    return;
  }
  const handler = (e: Event) => {
    const ev = e as DeviceOrientationEvent & { webkitCompassHeading?: number };
    let heading: number | null = null;
    if (typeof ev.webkitCompassHeading === 'number') heading = ev.webkitCompassHeading;
    else if (ev.absolute && typeof ev.alpha === 'number') heading = (360 - ev.alpha) % 360;
    if (heading !== null) {
      S.heading = heading;
      updateNeedle();
    }
  };
  window.addEventListener('deviceorientationabsolute', handler, true);
  window.addEventListener('deviceorientation', handler, true);
  S.compassOn = true;
  toast(t('toast_compass_on', S.lang));
}

function userPos(): LatLon | null {
  const b = S.current?.decoded.bulletin;
  if (b && S.previewInside && b.zone.length >= 3) return previewPoint(b.zone);
  return S.pos;
}

function previewPoint(zone: LatLon[]): LatLon {
  const c = centroid(zone);
  if (pointInPolygon(c, zone)) return c;
  const v = zone[0];
  return [v[0] + (c[0] - v[0]) * 0.2, v[1] + (c[1] - v[1]) * 0.2];
}

let lastLiveRender = 0;
function refreshLive(force = false): void {
  if ($('#bulletin').classList.contains('hidden') || !S.current) return;
  const now = Date.now();
  if (!force && now - lastLiveRender < 4000) return;
  lastLiveRender = now;
  renderBulletin();
}

// ---------------------------------------------------------------- rendering: listening

function updateListen(): void {
  const L = S.lang;
  $('#orb').className = `orb${S.listening ? ' live' : ''}${S.busy ? ' busy' : ''}`;
  const st = $('#scopeState');
  st.textContent = t(S.busy === 'practice' ? 'gl_practice_state' : S.busy === 'relay' ? 'gl_transmitting_state' : S.listening ? 'gl_listening_state' : 'gl_off_air', L);
  $('#scopeLabel').textContent = t('gl_signal', L);
  $('#langTitleText').textContent = t('gl_language', L);
  $('#langClose').textContent = t('gl_close', L);
  st.classList.toggle('on', S.listening || S.busy !== '');
  renderCandles();

  const p = S.progress;
  let main = S.listening ? t('listening', L) : t('hold_near', L);
  let sub = '';
  if (p && !p.complete) {
    main = t('pieces', L, { n: p.count, total: p.total });
    if (Date.now() - S.lastFrameAt > 6000) sub = t('missing_hint', L);
  } else if (p?.complete) {
    main = '✓';
  }
  if (S.busy === 'practice' && !sub) sub = t('gl_practice_sub', L);
  $('#status').innerHTML = `${esc(main)}${sub ? `<small>${esc(sub)}</small>` : ''}`;

  $('#listenButtons').innerHTML = S.listening
    ? `<button class="btn btn-listen" id="stopBtn">${icon('Square', 20)} ${esc(t('gl_stop_listening', L))}</button>`
    : `<button class="btn btn-primary btn-listen" id="startBtn">${icon('Mic', 22)} ${esc(t('start_listening', L))}</button>`;

  $('#altButtons').innerHTML = `
    <button class="btn" id="practiceBtn" ${S.busy ? 'disabled' : ''}>${icon('Play', 18)} ${esc(t('gl_practice', L))}</button>
    <button class="btn" id="fileBtn">${icon('Upload', 18)} ${esc(t('gl_decode_file', L))}</button>
    ${S.current ? `<button class="btn" id="lastBtn">${icon('FileText', 18)} ${esc(t('gl_last_bulletin', L))}</button>` : ''}`;
  $('#offlineNote').textContent = t('works_offline', L);
  $('#langName').textContent = langInfo(L).name;
}

function renderCandles(): void {
  const el = $('#candles');
  const p = S.progress;
  if (!p) {
    el.innerHTML = '';
    return;
  }
  if (el.children.length !== p.total) {
    el.innerHTML = p.received.map(() => '<div class="candle"><div class="flame"></div><div class="stick"></div></div>').join('');
  }
  p.received.forEach((on, i) => el.children[i].classList.toggle('lit', on));
}

// ---------------------------------------------------------------- rendering: bulletin

function showBulletin(reveal: boolean): void {
  if (!S.current) return;
  $('#listen').classList.add('hidden');
  const el = $('#bulletin');
  el.classList.remove('hidden');
  renderBulletin();
  if (reveal) {
    navigator.vibrate?.([70, 50, 160]);
    el.classList.remove('developing');
    void el.offsetWidth;
    el.classList.add('developing');
    const n = $('#noise');
    n.classList.remove('on');
    void n.offsetWidth;
    n.classList.add('on');
    noise.start();
    setTimeout(() => noise.stop(), 2000);
  }
  window.scrollTo({ top: 0 });
  ensureLocation();
}

function showListen(): void {
  $('#bulletin').classList.add('hidden');
  $('#listen').classList.remove('hidden');
  updateListen();
}

function sealBanner(seal: SealStatus, L: Lang): string {
  if (seal.state === 'sealed') {
    return `<div class="seal sealed">${'<span class="stamp">' + icon('ShieldCheck', 22) + '</span>'}<div>${esc(t('sealed_by', L, { issuer: seal.issuer.name }))}<small>${esc(t('gl_seal_verified', L))}</small></div></div>`;
  }
  if (seal.state === 'broken') {
    return `<div class="seal broken" role="alert"><span class="stamp">${icon('ShieldX', 22)}</span><div>${esc(t('broken_seal', L))}<small>${esc(t(seal.reason === 'unknown-issuer' ? 'gl_seal_unknown_issuer' : 'gl_seal_mismatch', L))}</small></div></div>`;
  }
  return `<div class="seal unsigned"><span class="stamp">${icon('ShieldQuestionMark', 22)}</span><div>${esc(t('unsigned', L))}</div></div>`;
}

function nearestOf(places: Place[], ref: LatLon): Place | undefined {
  return places.slice().sort((a, b) => distance(ref, [a.lat, a.lon]) - distance(ref, [b.lat, b.lon]))[0];
}

function statusCard(b: Bulletin, user: LatLon | null, L: Lang): string {
  if (b.zone.length < 3) return '';
  if (!user) {
    const msg = S.posState === 'asking' ? '…' : t('locate_me', L);
    return `<div class="status-card unknown">${icon('LocateFixed', 24)}<span style="flex:1">${esc(msg)}</span>
      <button class="chip" data-action="locate">${icon('Crosshair', 16)} ${esc(t('gl_locate', L))}</button>
      <button class="chip" data-action="preview">${esc(t('gl_preview_inside', L))}</button></div>`;
  }
  const previewNote = S.previewInside ? `<span class="preview-note">${esc(t('gl_preview_location', L))} <button class="chip" data-action="preview-off">${esc(t('gl_use_real_location', L))}</button></span>` : '';
  if (pointInPolygon(user, b.zone)) {
    return `<div class="status-card inside" role="alert">${icon('TriangleExclamationPoint', 30)}<div>${esc(t('inside_zone', L))}${previewNote}</div></div>`;
  }
  const d = distanceToPolygon(user, b.zone);
  const far = d > 50000
    ? `<span class="preview-note">${esc(t('gl_other_area', L))} <button class="chip" data-action="preview">${esc(t('gl_preview_there', L))}</button></span>`
    : '';
  return `<div class="status-card outside">${icon('ShieldCheck', 28)}<div>${esc(t('outside_zone', L, { dist: formatDistance(d) }))}${far}${previewNote}</div></div>`;
}

function guideCard(b: Bulletin, user: LatLon | null, L: Lang): string {
  const candidates = b.places.filter((p) => p.type !== PLACE.HAZARD);
  if (!candidates.length) return '';
  const types = [...new Set(candidates.map((p) => p.type))];
  if (!types.includes(S.targetType)) S.targetType = types[0];
  const ref = user ?? centroid(b.zone.length ? b.zone : candidates.map((p) => [p.lat, p.lon] as LatLon));
  const target = nearestOf(candidates.filter((p) => p.type === S.targetType), ref)!;
  const d = distance(ref, [target.lat, target.lon]);
  const brg = bearing(ref, [target.lat, target.lon]);
  return `<section class="guide" aria-label="${esc(t('head_this_way', L))}">
    <div class="dial" data-action="compass" role="button" tabindex="0" aria-label="${esc(t('head_this_way', L))}: ${cardinal(brg)}">
      <div class="rose" id="rose"><span class="n">N</span><span class="e">E</span><span class="s">S</span><span class="w">W</span></div>
      <div class="needle" id="needle" data-bearing="${brg.toFixed(1)}">${FLAME_SVG}</div>
      <div class="hub"></div>
    </div>
    <div>
      <p class="eyebrow">${esc(t('nearest', L, { place: placeTypeName(target.type, L) }))}</p>
      <h3>${esc(target.label || placeTypeName(target.type, L))}</h3>
      ${user
        ? `<div class="dist">${formatDistance(d)} <span style="font-size:.9rem">${cardinal(brg)}</span></div><div class="sub">${esc(t('walk_min', L, { min: walkMinutes(d) }))}</div>`
        : `<div class="sub">${esc(t('locate_me', L))}</div>`}
      <div class="targets">${types
        .map((ty) => `<button class="chip target-chip" data-action="target" data-type="${ty}" aria-pressed="${ty === S.targetType}">${icon(placeIcon(ty), 16)} ${esc(placeTypeName(ty, L))}</button>`)
        .join('')}</div>
    </div>
  </section>`;
}

function updateNeedle(): void {
  const needle = document.getElementById('needle');
  const rose = document.getElementById('rose');
  if (!needle || !rose) return;
  const brg = Number(needle.dataset.bearing ?? 0);
  const heading = S.heading ?? 0;
  rose.style.transform = `rotate(${-heading}deg)`;
  needle.style.transform = `rotate(${brg - heading}deg)`;
}

function placeFlags(p: Place, L: Lang): string {
  const flags: string[] = [];
  flags.push(p.open ? `<span class="flag">${esc(t('open', L))}</span>` : `<span class="flag bad">${esc(t('full', L))}</span>`);
  if (p.pets) flags.push(`<span class="flag">${esc(t('pets', L))}</span>`);
  if (p.accessible) flags.push(`<span class="flag">${esc(t('accessible', L))}</span>`);
  if (p.power) flags.push(`<span class="flag">${esc(t('power', L))}</span>`);
  return flags.join('');
}

function renderBulletin(): void {
  const r = S.current;
  if (!r) return;
  const L = S.lang;
  const b = r.decoded.bulletin;
  const now = Date.now();
  const user = userPos();
  const validUntil = b.issuedAt + b.validMinutes * 60000;
  const expired = isExpired(b, now);
  const ref = user ?? centroid(b.zone.length ? b.zone : b.places.map((p) => [p.lat, p.lon] as LatLon));
  const sortedPlaces = b.places.slice().sort((a, c) => distance(ref, [a.lat, a.lon]) - distance(ref, [c.lat, c.lon]));
  const targetPlace = nearestOf(b.places.filter((p) => p.type === S.targetType && p.type !== PLACE.HAZARD), ref);

  const el = $('#bulletin');
  el.dir = langInfo(L).dir;
  el.lang = L;
  el.innerHTML = `
    ${b.drill ? `<div class="drill">${icon('Megaphone', 20)} ${esc(t('drill', L))}</div>` : ''}
    ${sealBanner(r.seal, L)}
    <section class="hero sev-${b.severity}">
      <div class="hero-icon">${icon(hazardIcon(b.hazard), 44)}</div>
      <div>
        <p class="sev">${esc(severityName(b.severity, L))}</p>
        <h1>${esc(hazardName(b.hazard, L))}</h1>
        <p class="meta ${expired ? 'expired' : ''}">${esc(t('issued', L, { ago: formatAgo(b.issuedAt, now, L) }))} · ${esc(expired ? t('expired', L) : t('valid_until', L, { time: formatTime(validUntil, L) }))}</p>
      </div>
    </section>
    ${statusCard(b, user, L)}
    ${guideCard(b, user, L)}
    <section class="card">
      <h2>${esc(t('what_to_do', L))}</h2>
      <ul class="msgs">${b.messages
        .map((m) => {
          const def = phraseDef(m.code);
          return `<li class="msg tone-${def?.tone ?? 'info'}">${icon(def?.icon ?? 'TriangleExclamationPoint', 28)}<span>${esc(messageText(m, L))}</span></li>`;
        })
        .join('')}</ul>
    </section>
    <div id="echoHost"></div>
    <section class="card" aria-label="${esc(t('danger_zone', L))}">
      ${renderRadar(b, { user, target: targetPlace ? [targetPlace.lat, targetPlace.lon] : null, lang: L })}
    </section>
    <section class="card">
      <h2>${esc(t('places', L))}</h2>
      <ul class="places">${sortedPlaces
        .map((p) => {
          const d = distance(ref, [p.lat, p.lon]);
          return `<li>
            <span class="p-icon ${p.type === PLACE.HAZARD ? 'danger' : ''}">${icon(placeIcon(p.type), 22)}</span>
            <span class="p-main"><span class="p-name">${esc(p.label || placeTypeName(p.type, L))}</span>
              <span class="flags"><span class="flag">${esc(placeTypeName(p.type, L))}</span>${placeFlags(p, L)}</span></span>
            ${user ? `<span class="p-dist">${formatDistance(d)}</span>` : ''}
          </li>`;
        })
        .join('')}</ul>
    </section>
    ${b.nextBroadcastAt ? `<p class="next">${icon('Radio', 18)} ${esc(t('next_broadcast', L, { time: formatTime(b.nextBroadcastAt, L) }))}</p>` : ''}
    <div class="actions" id="actions"></div>
    <p class="receipt">${esc(t('gl_receipt', L, { via: t(VIA_KEY[r.via], L), bytes: r.decoded.size, pieces: r.frames.length, time: formatTime(r.receivedAt, L) }))}</p>`;
  renderActions();
  $('#echoHost').replaceWith(echoPanel.root);
  echoPanel.render();
  updateNeedle();
}

function renderActions(): void {
  const el = document.getElementById('actions');
  if (!el) return;
  const L = S.lang;
  el.innerHTML = `
    <button class="btn btn-primary" data-action="read">${icon(S.speaking ? 'Square' : 'Volume2', 20)} ${esc(S.speaking ? t('gl_stop', L) : t('read_aloud', L))}</button>
    <button class="btn" data-action="relay" ${S.busy ? 'disabled' : ''}>${icon('Share2', 20)} ${esc(S.busy === 'relay' ? t('gl_transmitting', L) : t('pass_on', L))}</button>
    <button class="btn wide" data-action="listen">${icon('Radio', 20)} ${esc(t('start_listening', L))}</button>`;
}

function speechText(r: Received, L: Lang): string {
  const b = r.decoded.bulletin;
  const parts: string[] = [];
  if (b.drill) parts.push(t('drill', L));
  parts.push(`${severityName(b.severity, L)}: ${hazardName(b.hazard, L)}`);
  const user = userPos();
  if (user && b.zone.length >= 3) {
    parts.push(pointInPolygon(user, b.zone) ? t('inside_zone', L) : t('outside_zone', L, { dist: formatDistance(distanceToPolygon(user, b.zone)) }));
  }
  for (const m of b.messages) parts.push(messageText(m, L));
  parts.push(echoPanel.speech(L));
  const ref = user ?? centroid(b.zone);
  const target = nearestOf(b.places.filter((p) => p.type === S.targetType), ref);
  if (target) {
    const label = target.label || placeTypeName(target.type, L);
    parts.push(`${t('nearest', L, { place: label })}${user ? `, ${formatDistance(distance(ref, [target.lat, target.lon]))}` : ''}`);
  }
  return parts.join('. ');
}

async function readAloud(): Promise<void> {
  if (!S.current) return;
  if (S.speaking) {
    speechSynthesis.cancel();
    S.speaking = false;
    renderActions();
    return;
  }
  if (typeof speechSynthesis === 'undefined') {
    toast(t('toast_no_voices', S.lang));
    return;
  }
  S.speaking = true;
  renderActions();
  await speak(speechText(S.current, S.lang), langInfo(S.lang).tts);
  S.speaking = false;
  renderActions();
}

// ---------------------------------------------------------------- language

function renderLangList(): void {
  $('#langList').innerHTML = LANGUAGES.map(
    (l) => `<button class="btn" data-lang="${l.code}" lang="${l.code}" aria-pressed="${l.code === S.lang}">${esc(l.name)}</button>`,
  ).join('');
}

function setLang(code: Lang): void {
  S.lang = code;
  store.set('gl.lang', code);
  document.documentElement.lang = code;
  renderLangList();
  updateListen();
  collector.render();
  if (!$('#bulletin').classList.contains('hidden')) renderBulletin();
}

// ---------------------------------------------------------------- events

document.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  const langBtn = target.closest<HTMLElement>('[data-lang]');
  if (langBtn) {
    setLang(langBtn.dataset.lang as Lang);
    ($('#langDialog') as HTMLDialogElement).close();
    return;
  }
  const btn = target.closest<HTMLElement>('button, [data-action]');
  if (!btn) return;
  switch (btn.id) {
    case 'startBtn':
      void startListening();
      return;
    case 'stopBtn':
      stopListening();
      return;
    case 'practiceBtn':
      void practice();
      return;
    case 'fileBtn':
      ($('#fileInput') as HTMLInputElement).click();
      return;
    case 'lastBtn':
      showBulletin(false);
      return;
    case 'langBtn':
      renderLangList();
      ($('#langDialog') as HTMLDialogElement).showModal();
      return;
    case 'langClose':
      ($('#langDialog') as HTMLDialogElement).close();
      return;
  }
  switch (btn.dataset.action) {
    case 'read':
      void readAloud();
      break;
    case 'relay':
      void passItOn();
      break;
    case 'listen':
      showListen();
      if (!S.listening) void startListening();
      break;
    case 'target':
      S.targetType = Number(btn.dataset.type);
      renderBulletin();
      break;
    case 'compass':
      void enableCompass();
      break;
    case 'locate':
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      watchId = null;
      ensureLocation();
      renderBulletin();
      break;
    case 'preview':
      S.previewInside = true;
      renderBulletin();
      break;
    case 'preview-off':
      S.previewInside = false;
      renderBulletin();
      break;
  }
});

document.addEventListener('keydown', (e) => {
  const el = e.target as HTMLElement;
  if ((e.key === 'Enter' || e.key === ' ') && el.dataset.action === 'compass') {
    e.preventDefault();
    void enableCompass();
  }
});

($('#fileInput') as HTMLInputElement).addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) void decodeFile(file);
  input.value = '';
});

// Keep the candles' "missing pieces" hint honest when a broadcast ends early.
setInterval(() => {
  if (S.progress && !S.progress.complete && !$('#listen').classList.contains('hidden')) updateListen();
}, 3000);

document.documentElement.lang = S.lang;
updateListen();
void loadLast();
