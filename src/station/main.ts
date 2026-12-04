// Station: the broadcaster. Pick a live alert or a drill, place shelters, choose
// phrase codes, seal it, and put it on air as sound that any radio can carry.
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/600.css';
import 'leaflet/dist/leaflet.css';
import '../shared/ui/base.css';
import './station.css';

import L from 'leaflet';
import QRCode from 'qrcode';
import { buildBroadcast, encodeWav, playSamples, speak, type BroadcastAudio, type Playback } from '../shared/audio';
import {
  BulletinError, LIMITS, decodeBulletin, encodeBulletin, encodeSignedPart,
  type Bulletin, type DecodedBulletin, type Message, type Place, type Severity,
} from '../shared/bulletin';
import { splitIntoFrames } from '../shared/frames';
import { circlePolygon, type LatLon } from '../shared/geo';
import { Modem, type Speed } from '../shared/ggwave';
import {
  HAZARD, HAZARDS, LANGUAGES, PHRASES, PLACE_TYPES, SEVERITIES, formatTime, hazardIcon, hazardName, langInfo,
  messageText, phraseByKey, phraseDef, placeIcon, placeTypeName, severityName, t, type Lang, type PhraseDef,
} from '../shared/i18n';
import { icon } from '../shared/icons';
import { demoPlaces, roundToMinute } from '../shared/scenario';
import { DEMO_ISSUER, DEMO_SECRET_KEY_HEX, checkSeal, randomSecretKeyHex, signBytes, type SealStatus } from '../shared/seal';
import { $, esc, store, toast } from '../shared/ui/dom';
import { Waterfall } from '../shared/ui/visuals';
import { fetchNws, fetchUsgs, type AlertItem } from './alerts';
import { aiAvailability, chromeModel, suggestWithModel, type FallbackReason } from './ai-suggest';
import { suggestPlaces } from './places';
import { mountEcho } from './echo';

interface EditablePlace extends Place {
  id: number;
}
type SealMode = 'demo' | 'forged' | 'none';
type Tab = 'drill' | 'nws' | 'usgs';

const DEFAULT_CENTER: LatLon = store.get<LatLon>('st.center', [35.5951, -82.5515]);
let nextId = 1;
const withId = (p: Place): EditablePlace => ({ ...p, id: nextId++ });
const stripId = (p: EditablePlace): Place => ({
  type: p.type, lat: p.lat, lon: p.lon, open: p.open, pets: p.pets, accessible: p.accessible, power: p.power,
  ...(p.label ? { label: p.label } : {}),
});
const code = (key: string) => phraseByKey(key)!.code;

type DrillMsg = string | [string, number];
const DRILLS: { key: string; title: string; hazard: number; severity: Severity; messages: DrillMsg[] }[] = [
  { key: 'flood', title: 'Flash flood', hazard: HAZARD.FLOOD, severity: 3, messages: ['HIGHER_GROUND', 'NO_FLOODWATER', 'SHELTERS_OPEN', 'PETS_WELCOME', ['WATER_AT', 90], 'STAY_TUNED'] },
  { key: 'fire', title: 'Wildfire', hazard: HAZARD.WILDFIRE, severity: 3, messages: [['EVACUATE_BY', 45], 'BRING_ESSENTIALS', 'CLOSE_WINDOWS', 'COVER_FACE', 'SHELTERS_OPEN', 'STAY_TUNED'] },
  { key: 'quake', title: 'Earthquake', hazard: HAZARD.EARTHQUAKE, severity: 2, messages: ['DROP_COVER', 'AFTERSHOCKS', 'POWER_LINES', 'IF_TRAPPED', 'MEDICAL_AID', 'STAY_TUNED'] },
  { key: 'hurricane', title: 'Hurricane', hazard: HAZARD.HURRICANE, severity: 3, messages: [['ARRIVES_AT', 180], ['EVACUATE_BY', 120], 'SHELTERS_OPEN', 'NO_GENERATOR_INSIDE', 'CHARGING', 'STAY_TUNED'] },
  { key: 'chemical', title: 'Chemical leak', hazard: HAZARD.CHEMICAL, severity: 2, messages: ['STAY_INDOORS', 'CLOSE_WINDOWS', 'COVER_FACE', 'CHECK_NEIGHBORS', 'STAY_TUNED'] },
];

function drillMessages(list: DrillMsg[]): Message[] {
  const now = roundToMinute(Date.now());
  return list.map((m) => (typeof m === 'string' ? { code: code(m) } : { code: code(m[0]), param: now + m[1] * 60000 }));
}

const S = {
  tab: 'drill' as Tab,
  sourceLabel: 'Drill · Flash flood',
  selectedAlert: '',
  hazard: HAZARD.FLOOD,
  severity: 3 as Severity,
  drill: true,
  center: DEFAULT_CENTER,
  radiusM: 1300,
  zone: circlePolygon(DEFAULT_CENTER, 1300, 10),
  zoneFromAlert: false,
  suggestion: null as null | { source: 'ai' | 'rules'; reason?: FallbackReason; edited: boolean; reviewed: boolean },
  aiAvailable: false,
  aiBusy: false,
  places: demoPlaces(DEFAULT_CENTER).map(withId),
  messages: drillMessages(DRILLS[0].messages),
  validHours: 6,
  nextMinutes: 30,
  seal: 'demo' as SealMode,
  speed: 'fast' as Speed,
  repeats: 2,
  spoken: true,
  spokenLangs: ['en', 'es'] as (Lang | '')[],
  previewLangs: store.get<Lang[]>('st.preview', ['en', 'es', 'ta']),
  addType: null as number | null,
  onAir: false,
};

// ---------------------------------------------------------------- layout

$('#app').innerHTML = `
<header class="st-top">
  <div class="logo">${icon('Radio', 20)} DEAD AIR <span>STATION</span></div>
  <span class="src-label" id="srcLabel"></span>
  <div class="top-right">
    <button class="chip" id="qrBtn">${icon('QrCode', 16)} Ghostlight on a phone</button>
    <div class="onair-lamp" id="lamp" aria-live="polite">ON AIR</div>
  </div>
</header>
<div class="st-grid">
  <aside class="st-feed" aria-label="Alert sources">
    <div class="tabs" role="tablist">
      <button role="tab" data-tab="drill">Drills</button>
      <button role="tab" data-tab="nws">US alerts</button>
      <button role="tab" data-tab="usgs">Quakes</button>
    </div>
    <div id="feed" class="feed"></div>
    <div id="echoHost"></div>
  </aside>
  <section class="st-map" aria-label="Map">
    <div id="map"></div>
    <div class="map-tools" id="mapTools"></div>
    <div class="add-hint hidden" id="addHint"></div>
  </section>
  <section class="st-compose" id="compose" aria-label="Bulletin"></section>
</div>
<footer class="st-air">
  <button class="air-btn" id="airBtn"></button>
  <div class="air-scope"><canvas id="airScope" aria-hidden="true"></canvas><span class="scope-tag">Output</span><div class="timeline" id="timeline"></div></div>
  <div class="air-side">
    <div class="meter" id="meter" aria-live="polite"></div>
    <div class="air-opts" id="airOpts"></div>
  </div>
</footer>
<dialog id="qrDialog" aria-labelledby="qrTitle">
  <div class="dialog-body qr-box">
    <h2 id="qrTitle">Open Ghostlight on a phone</h2>
    <div id="qrSvg"></div>
    <code id="qrUrl"></code>
    <p class="feed hint" style="padding:0;margin:0">Open it once while online. After that it works with no internet.</p>
    <button class="btn" id="qrClose">Close</button>
  </div>
</dialog>`;

const waterfall = new Waterfall($('#airScope') as HTMLCanvasElement, { hue: [255, 191, 77] });

// ---------------------------------------------------------------- map

const map = L.map('map', { zoomControl: true, worldCopyJump: true }).setView(S.center, 13);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  className: 'tiles-dark',
}).addTo(map);

const zoneLayer = L.polygon(S.zone, { color: '#ff5a5a', weight: 2, fillColor: '#ff5a5a', fillOpacity: 0.13, dashArray: '6 6' }).addTo(map);
const centerMarker = L.marker(S.center, {
  draggable: true,
  title: 'Drag to move the danger zone',
  icon: L.divIcon({ className: 'pin-wrap', html: `<div class="center-pin">${icon('Crosshair', 16)}</div>`, iconSize: [30, 30], iconAnchor: [15, 15] }),
}).addTo(map);
const placeLayer = L.layerGroup().addTo(map);
const echo = mountEcho({ host: $('#echoHost'), map, isOnAir: () => S.onAir });

centerMarker.on('drag', () => {
  const ll = centerMarker.getLatLng();
  moveZoneTo([ll.lat, ll.lng], false);
});

map.on('click', (e: L.LeafletMouseEvent) => {
  if (S.addType === null) return;
  addPlace(S.addType, [e.latlng.lat, e.latlng.lng]);
});

function pinIcon(type: number): L.DivIcon {
  const danger = PLACE_TYPES.find((p) => p.code === type)?.key === 'HAZARD';
  return L.divIcon({ className: 'pin-wrap', html: `<div class="pin ${danger ? 'danger' : ''}">${icon(placeIcon(type), 16)}</div>`, iconSize: [30, 30], iconAnchor: [15, 15] });
}

function syncMap(): void {
  zoneLayer.setLatLngs(S.zone);
  centerMarker.setLatLng(S.center);
  placeLayer.clearLayers();
  for (const p of S.places) {
    const m = L.marker([p.lat, p.lon], { draggable: true, icon: pinIcon(p.type), title: p.label || placeTypeName(p.type, 'en') });
    m.on('dragend', () => {
      const ll = m.getLatLng();
      p.lat = ll.lat;
      p.lon = ll.lng;
      schedule();
    });
    m.addTo(placeLayer);
  }
}

function moveZoneTo(c: LatLon, movePlaces: boolean): void {
  const dLat = c[0] - S.center[0];
  const dLon = c[1] - S.center[1];
  if (S.zoneFromAlert) S.zone = S.zone.map(([la, lo]) => [la + dLat, lo + dLon] as LatLon);
  else S.zone = circlePolygon(c, S.radiusM, 10);
  if (movePlaces) for (const p of S.places) {
    p.lat += dLat;
    p.lon += dLon;
  }
  S.center = c;
  store.set('st.center', c);
  zoneLayer.setLatLngs(S.zone);
  if (movePlaces) syncMap();
  schedule();
}

function addPlace(type: number, at: LatLon): void {
  if (S.places.length >= LIMITS.places) {
    toast(`A bulletin can carry up to ${LIMITS.places} places.`);
    return;
  }
  const n = S.places.filter((p) => p.type === type).length + 1;
  S.places.push(withId({ type, lat: at[0], lon: at[1], open: true, pets: false, accessible: true, power: false, label: `${placeTypeName(type, 'en')} ${n}`.slice(0, 20) }));
  renderAll();
}

// ---------------------------------------------------------------- composing

const modemPromise = Modem.create(48000);
const forgedKey = randomSecretKeyHex();

interface Composed {
  bulletin: Bulletin;
  bytes: Uint8Array;
  frames: Uint8Array[];
  audio: BroadcastAudio;
  decoded: DecodedBulletin;
  seal: SealStatus;
}

let composed: Composed | null = null;
let composeError = '';
let composeSeq = 0;
let composeTimer: ReturnType<typeof setTimeout> | undefined;

function schedule(): void {
  clearTimeout(composeTimer);
  composeTimer = setTimeout(() => void compose(), 160);
}

async function compose(): Promise<Composed | null> {
  const seq = ++composeSeq;
  try {
    const issuedAt = roundToMinute(Date.now());
    const bulletin: Bulletin = {
      issuerId: DEMO_ISSUER.id,
      serial: Math.floor(issuedAt / 60000) & 0xffff,
      issuedAt,
      validMinutes: Math.max(1, Math.round(S.validHours * 60)),
      hazard: S.hazard,
      severity: S.severity,
      drill: S.drill,
      zone: S.zone,
      places: S.places.map(stripId),
      messages: S.messages,
      ...(S.nextMinutes > 0 ? { nextBroadcastAt: issuedAt + S.nextMinutes * 60000 } : {}),
    };
    if (!bulletin.messages.length) throw new BulletinError('Add at least one message.');
    const sig = S.seal === 'none' ? undefined : await signBytes(encodeSignedPart(bulletin, true), S.seal === 'demo' ? DEMO_SECRET_KEY_HEX : forgedKey);
    const bytes = encodeBulletin(bulletin, sig);
    const frames = splitIntoFrames(bytes);
    const audio = buildBroadcast(await modemPromise, frames, S.speed, { repeats: S.repeats });
    const decoded = decodeBulletin(bytes);
    const seal = await checkSeal(decoded);
    if (seq !== composeSeq) return null;
    composed = { bulletin, bytes, frames, audio, decoded, seal };
    composeError = '';
  } catch (err) {
    if (seq !== composeSeq) return null;
    composed = null;
    composeError = err instanceof BulletinError || err instanceof RangeError ? err.message : `Could not build the bulletin: ${(err as Error).message}`;
  }
  renderMeter();
  renderPreview();
  renderTimeline();
  return composed;
}

// ---------------------------------------------------------------- rendering

const sevVar = (s: number) => ['var(--phosphor)', 'var(--amber)', 'var(--orange)', 'var(--danger)'][s] ?? 'var(--phosphor)';

let nwsCache: Promise<AlertItem[]> | null = null;
let usgsCache: Promise<AlertItem[]> | null = null;
const alertsById = new Map<string, AlertItem>();

async function renderFeed(): Promise<void> {
  document.querySelectorAll<HTMLElement>('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === S.tab)));
  const el = $('#feed');
  if (S.tab === 'drill') {
    el.innerHTML = `<p class="hint">Drills are built around the red crosshair. Drag it, or jump to your location from the map.</p>
      ${DRILLS.map((d) => `<button class="alert-item" data-drill="${d.key}" style="--sev:${sevVar(d.severity)}">
        <strong>${icon(hazardIcon(d.hazard), 16)} ${esc(d.title)} drill</strong>
        <div class="area">${d.messages.length} messages · 5 places · ${esc(severityName(d.severity, 'en'))}</div></button>`).join('')}`;
    return;
  }
  const tab = S.tab;
  el.innerHTML = `<p class="hint">Loading live ${tab === 'nws' ? 'National Weather Service alerts' : 'USGS earthquakes'}…</p>`;
  try {
    const items = await (tab === 'nws' ? (nwsCache ??= fetchNws()) : (usgsCache ??= fetchUsgs()));
    if (S.tab !== tab) return;
    items.forEach((a) => alertsById.set(a.id, a));
    el.innerHTML = items.length
      ? `<p class="hint">${items.length} live ${tab === 'nws' ? 'alerts with a mapped area' : 'earthquakes (M4.5+, past week)'}. Pick one to start a bulletin.</p>` +
        items.map((a) => `<button class="alert-item" data-alert="${esc(a.id)}" aria-current="${a.id === S.selectedAlert}" style="--sev:${sevVar(a.severity)}">
          <strong>${icon(hazardIcon(a.hazard), 16)} ${esc(a.title)}</strong>
          <div class="area">${esc(a.area)}</div>
          ${a.expires ? `<div class="when">until ${esc(formatTime(a.expires, 'en'))}</div>` : ''}</button>`).join('')
      : '<p class="hint">No active alerts with a mapped area right now. Drills still work.</p>';
  } catch (err) {
    if (tab === 'nws') nwsCache = null;
    else usgsCache = null;
    if (S.tab === tab) el.innerHTML = `<p class="hint">Could not load the feed (${esc((err as Error).message)}). Drills work offline.</p>`;
  }
}

function renderTools(): void {
  $('#mapTools').innerHTML = `
    <div class="tool-group"><button class="tool-btn" id="locateBtn">${icon('LocateFixed', 16)} My location</button></div>
    <div class="tool-group"><span class="label">Zone</span>${
      S.zoneFromAlert
        ? `<span class="tool-btn">From alert</span><button class="tool-btn" id="circleBtn">${icon('Crosshair', 14)} Circle</button>`
        : `<input type="range" id="radiusInp" min="300" max="25000" step="100" value="${S.radiusM}" aria-label="Danger zone radius"/><span class="mono" id="radiusVal">${(S.radiusM / 1000).toFixed(1)} km</span>`
    }</div>
    <div class="tool-group"><span class="label">Add place</span>${PLACE_TYPES.map(
      (pt) => `<button class="tool-btn" data-add="${pt.code}" aria-pressed="${S.addType === pt.code}" title="Add ${esc(pt.text.en)}" aria-label="Add ${esc(pt.text.en)}">${icon(pt.icon ?? 'MapPin', 16)}</button>`,
    ).join('')}</div>`;
  const hint = $('#addHint');
  hint.classList.toggle('hidden', S.addType === null);
  if (S.addType !== null) hint.textContent = `Click the map to add: ${placeTypeName(S.addType, 'en')} · Esc to stop`;
  map.getContainer().style.cursor = S.addType === null ? '' : 'crosshair';
}

function phraseOptions(): string {
  const groups: [string, PhraseDef[]][] = [
    ['Danger', PHRASES.filter((p) => p.tone === 'danger')],
    ['Action', PHRASES.filter((p) => p.tone === 'action')],
    ['Information', PHRASES.filter((p) => p.tone === 'info')],
  ];
  return groups
    .map(([label, list]) => `<optgroup label="${label}">${list.map((p) => `<option value="${p.code}">${esc(p.text.en.replace(/\{\w+\}/g, '…'))}</option>`).join('')}</optgroup>`)
    .join('');
}

function msgChip(m: Message, i: number): string {
  const def = phraseDef(m.code);
  return `<div class="msg-chip tone-${def?.tone ?? 'info'}">${icon(def?.icon ?? 'TriangleExclamationPoint', 18)}<span>${esc(messageText(m, 'en'))}</span>
    <button class="icon-btn" data-rmmsg="${i}" aria-label="Remove message">${icon('X', 16)}</button></div>`;
}

const FLAG_DEFS: { key: 'open' | 'pets' | 'accessible' | 'power'; icon: string; label: string }[] = [
  { key: 'open', icon: 'DoorClosed', label: 'Open (off = full)' },
  { key: 'pets', icon: 'PawPrint', label: 'Pets allowed' },
  { key: 'accessible', icon: 'PersonWheelchair', label: 'Wheelchair access' },
  { key: 'power', icon: 'Zap', label: 'Has power' },
];

function placeRow(p: EditablePlace): string {
  const danger = PLACE_TYPES.find((pt) => pt.code === p.type)?.key === 'HAZARD';
  return `<div class="place-row">
    <span class="p-ico ${danger ? 'danger' : ''}" title="${esc(placeTypeName(p.type, 'en'))}">${icon(placeIcon(p.type), 20)}</span>
    <input type="text" maxlength="20" value="${esc(p.label ?? '')}" data-label="${p.id}" aria-label="Name of ${esc(placeTypeName(p.type, 'en'))}" placeholder="${esc(placeTypeName(p.type, 'en'))}"/>
    <span class="flag-toggles">${FLAG_DEFS.map((f) => `<button data-flag="${f.key}" data-pid="${p.id}" aria-pressed="${p[f.key]}" title="${f.label}" aria-label="${f.label}">${icon(f.icon, 14)}</button>`).join('')}
      <button data-rmplace="${p.id}" title="Remove" aria-label="Remove place">${icon('Trash', 14)}</button></span>
  </div>`;
}

const AI_REASON: Record<FallbackReason, string> = {
  unsupported: 'the on-device AI is not available here',
  'not-downloaded': 'the on-device AI model is not downloaded yet',
  downloading: 'the on-device AI model is still downloading',
  failed: 'the on-device AI failed',
  empty: 'the on-device AI returned nothing usable',
};

function suggestionLabel(): string {
  const g = S.suggestion;
  if (!g) return '';
  const base = g.source === 'ai' ? 'Suggested by on-device AI' : `Suggested by keyword rules${g.reason ? ` (${AI_REASON[g.reason]})` : ''}`;
  return g.edited ? `${base}, edited` : base;
}

/** Button, honest source label and the review gate. Only for loaded alerts, never for drills. */
function aiControls(): string {
  const alert = alertsById.get(S.selectedAlert);
  if (!alert) return '';
  const g = S.suggestion;
  const button = S.aiAvailable
    ? `<div class="row ai-row"><button class="chip" id="aiBtn" ${S.aiBusy ? 'disabled' : ''}>${icon('Sparkles', 14)} ${S.aiBusy ? 'Asking the on-device AI…' : 'Suggest with on-device AI'}</button>
        <span class="hint-inline">Runs on this computer. Nothing is sent anywhere.</span></div>`
    : '';
  const label = g
    ? `<p class="ai-source" data-source="${g.source}">${icon(g.source === 'ai' ? 'Sparkles' : 'ListChecks', 14)} <strong>${esc(suggestionLabel())}.</strong> Check every message before going on air.</p>
       <label class="toggle ai-review"><input type="checkbox" id="aiReviewChk" ${g.reviewed ? 'checked' : ''}/> I reviewed every message</label>`
    : '';
  return button + label;
}

function announce(text: string): void {
  let el = document.getElementById('aiLive');
  if (!el) {
    el = document.createElement('p');
    el.id = 'aiLive';
    el.className = 'sr-only';
    el.setAttribute('role', 'status');
    document.body.append(el);
  }
  el.textContent = text;
}

async function aiSuggest(): Promise<void> {
  const alert = alertsById.get(S.selectedAlert);
  if (!alert || S.aiBusy) return;
  S.aiBusy = true;
  renderCompose();
  const rulesKeys = alert.messages.map((m) => phraseDef(m.code)?.key).filter((k): k is string => !!k);
  const result = await suggestWithModel(chromeModel(), { event: alert.title, headline: alert.headline, description: alert.description, instruction: alert.instruction }, rulesKeys);
  S.aiBusy = false;
  if (alertsById.get(S.selectedAlert) !== alert) return; // the operator picked something else meanwhile
  S.messages = result.keys.map((k) => ({ code: code(k) }));
  S.suggestion = { source: result.source, reason: result.reason, edited: false, reviewed: false };
  renderCompose();
  schedule();
  announce(`${suggestionLabel()}. ${S.messages.length} messages. Review them before going on air.`);
}

function renderCompose(): void {
  $('#compose').innerHTML = `<div class="compose">
    <div class="section"><h3>Hazard</h3>
      <div class="row">
        <select id="hazardSel" aria-label="Hazard" style="flex:1">${HAZARDS.map((h) => `<option value="${h.code}" ${h.code === S.hazard ? 'selected' : ''}>${esc(h.text.en)}</option>`).join('')}</select>
        <label class="toggle"><input type="checkbox" id="drillChk" ${S.drill ? 'checked' : ''}/> Drill</label>
      </div>
      <div class="row" style="margin-top:8px"><div class="seg sev" role="group" aria-label="Severity">${SEVERITIES.map(
        (s) => `<button data-sev="${s.code}" aria-pressed="${s.code === S.severity}">${esc(s.text.en)}</button>`,
      ).join('')}</div></div>
    </div>
    <div class="section"><h3>What people should do <span>${S.messages.length}/${LIMITS.messages}</span></h3>
      ${aiControls()}
      <div class="msg-chips">${S.messages.map(msgChip).join('') || '<div class="empty">Add at least one message.</div>'}</div>
      <div class="row"><select id="phraseSel" aria-label="Phrase to add" style="flex:1;min-width:0">${phraseOptions()}</select><span id="paramSlot"></span>
        <button class="btn" id="addMsgBtn">${icon('Plus', 16)} Add</button></div>
      <p class="feed hint" style="padding:0;margin:8px 0 0">Phrases travel as 2-byte codes. Each phone shows them in its own language.</p>
    </div>
    <div class="section"><h3>Places <span>${S.places.length}/${LIMITS.places}</span></h3>
      <div class="row" style="margin-bottom:8px"><button class="chip" id="suggestBtn">${icon('MapPin', 14)} Suggest real places from OpenStreetMap</button></div>
      <div class="place-rows">${S.places.map(placeRow).join('') || '<div class="empty">Use “Add place” on the map, or suggest real places nearby.</div>'}</div>
    </div>
    <div class="section"><h3>Timing</h3><div class="row">
      <label class="field">Valid for (hours)<input type="number" id="validInp" min="1" max="72" value="${S.validHours}"/></label>
      <label class="field">Next broadcast in (min, 0 = none)<input type="number" id="nextInp" min="0" max="720" value="${S.nextMinutes}"/></label>
    </div></div>
    <div class="section"><h3>Seal</h3><div class="seg" role="group" aria-label="Seal">
      <button data-seal="demo" aria-pressed="${S.seal === 'demo'}">${icon('ShieldCheck', 14)} Sealed</button>
      <button data-seal="forged" aria-pressed="${S.seal === 'forged'}">${icon('ShieldX', 14)} Forged</button>
      <button data-seal="none" aria-pressed="${S.seal === 'none'}">No seal</button></div>
      <p class="feed hint" style="padding:0;margin:8px 0 0">${S.seal === 'demo' ? `Signed as “${esc(DEMO_ISSUER.name)}” with Ed25519.` : S.seal === 'forged' ? 'Signed with a stranger’s key, to show what a fake looks like.' : 'Phones will show “source unknown”.'}</p>
    </div>
    <div class="section"><h3>Sound</h3><div class="row">
      <div class="seg" role="group" aria-label="Speed">${(['normal', 'fast', 'fastest'] as Speed[]).map((sp) => `<button data-speed="${sp}" aria-pressed="${sp === S.speed}">${sp[0].toUpperCase() + sp.slice(1)}</button>`).join('')}</div>
      <div class="seg" role="group" aria-label="Repeats">${[1, 2, 3].map((n) => `<button data-rep="${n}" aria-pressed="${n === S.repeats}">×${n}</button>`).join('')}</div>
    </div><p class="feed hint" style="padding:0;margin:8px 0 0">Repeating fills in pieces that phones missed the first time.</p></div>
    <div class="section"><h3>What phones will show</h3><div class="phones" id="phones"></div></div>
  </div>`;
  renderParamSlot();
  renderPreview();
}

function renderParamSlot(): void {
  const sel = document.getElementById('phraseSel') as HTMLSelectElement | null;
  if (!sel) return;
  const def = phraseDef(Number(sel.value));
  const slot = $('#paramSlot');
  if (def?.param === 'time') {
    const d = new Date(Date.now() + 60 * 60000);
    slot.innerHTML = `<input type="time" id="paramInp" aria-label="Time" value="${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}"/>`;
  } else if (def?.param === 'text') {
    slot.innerHTML = `<input type="text" id="paramInp" maxlength="24" placeholder="e.g. Route 19" aria-label="Detail"/>`;
  } else if (def?.param === 'number') {
    slot.innerHTML = `<input type="number" id="paramInp" min="0" max="65535" value="1" aria-label="Number"/>`;
  } else slot.innerHTML = '';
}

function addMessage(): void {
  if (S.messages.length >= LIMITS.messages) {
    toast(`A bulletin can carry up to ${LIMITS.messages} messages.`);
    return;
  }
  const def = phraseDef(Number(($('#phraseSel') as HTMLSelectElement).value));
  if (!def) return;
  const inp = document.getElementById('paramInp') as HTMLInputElement | null;
  const m: Message = { code: def.code };
  if (def.param === 'time' && inp?.value) {
    const [h, min] = inp.value.split(':').map(Number);
    const d = new Date();
    d.setHours(h, min, 0, 0);
    if (d.getTime() < Date.now() - 5 * 60000) d.setDate(d.getDate() + 1);
    m.param = d.getTime();
  } else if (def.param === 'text') {
    if (!inp?.value.trim()) {
      toast('Add the detail (for example, the road name).');
      return;
    }
    m.param = inp.value.trim();
  } else if (def.param === 'number') m.param = Number(inp?.value ?? 0);
  S.messages.push(m);
  if (S.suggestion) S.suggestion.edited = true;
  renderCompose();
  schedule();
}

function miniCard(c: Composed, lang: Lang): string {
  const b = c.decoded.bulletin;
  const sealIcon = c.seal.state === 'sealed' ? 'ShieldCheck' : c.seal.state === 'broken' ? 'ShieldX' : 'ShieldQuestionMark';
  const sealText = c.seal.state === 'sealed' ? t('sealed_by', lang, { issuer: c.seal.issuer.name }) : c.seal.state === 'broken' ? t('broken_seal', lang) : t('unsigned', lang);
  return `${b.drill ? `<div class="m-drill">${esc(t('drill', lang))}</div>` : ''}
    <div class="m-seal ${c.seal.state}">${icon(sealIcon, 13)} ${esc(sealText)}</div>
    <div class="m-hero sev-${b.severity}"><small>${esc(severityName(b.severity, lang))}</small><b>${esc(hazardName(b.hazard, lang))}</b></div>
    ${b.messages.slice(0, 6).map((m) => `<div class="m-msg">${icon(phraseDef(m.code)?.icon ?? 'TriangleExclamationPoint', 13)}<span>${esc(messageText(m, lang))}</span></div>`).join('')}`;
}

function renderPreview(): void {
  const el = document.getElementById('phones');
  if (!el) return;
  el.innerHTML = S.previewLangs
    .map((lang, slot) => `<div class="phone">
      <select data-slot="${slot}" aria-label="Preview language ${slot + 1}">${LANGUAGES.map((l) => `<option value="${l.code}" ${l.code === lang ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>
      <div class="mini" dir="${langInfo(lang).dir}" lang="${lang}">${composed ? miniCard(composed, lang) : `<div class="empty">${esc(composeError || 'Building…')}</div>`}</div>
    </div>`)
    .join('');
}

function renderMeter(): void {
  const el = $('#meter');
  if (composeError) {
    el.innerHTML = `<div class="error">${esc(composeError)}</div>`;
    return;
  }
  if (!composed) {
    el.innerHTML = '<span class="small">Building…</span>';
    return;
  }
  const secs = composed.audio.seconds;
  el.innerHTML = `<div class="big">${composed.bytes.length} B · ${composed.frames.length} frames</div>
    <div class="small">${secs.toFixed(1)} s of sound${S.repeats > 1 ? ` (${S.repeats} passes)` : ''} · ${secs <= 30 ? 'shorter than a radio ad' : 'about one radio ad'}</div>`;
}

function renderTimeline(progressSec = -1): void {
  const el = $('#timeline');
  if (!composed) {
    el.innerHTML = '';
    return;
  }
  const total = composed.audio.seconds;
  el.innerHTML =
    composed.audio.frameSpans
      .map((s) => `<div class="seg-frame ${progressSec >= s.end ? 'played' : ''}" style="left:${((s.start / total) * 100).toFixed(2)}%;width:${(((s.end - s.start) / total) * 100).toFixed(2)}%" title="Frame ${s.index + 1}"></div>`)
      .join('') + (progressSec >= 0 ? `<div class="playhead" style="left:${Math.min(100, (progressSec / total) * 100).toFixed(2)}%"></div>` : '');
}

function renderAir(): void {
  const btn = $('#airBtn');
  btn.classList.toggle('live', S.onAir);
  btn.innerHTML = S.onAir ? `${icon('Square', 26)}<span>STOP</span><small>broadcasting…</small>` : `${icon('Radio', 28)}<span>GO ON AIR</span><small>${S.spoken ? 'voice + data' : 'data only'}</small>`;
  $('#lamp').classList.toggle('live', S.onAir);
  echo.onAirChanged();
  $('#airOpts').innerHTML = `
    <label class="toggle"><input type="checkbox" id="spokenChk" ${S.spoken ? 'checked' : ''}/> Voice</label>
    ${[0, 1].map((i) => `<select data-spoken="${i}" aria-label="Spoken summary language ${i + 1}" ${S.spoken ? '' : 'disabled'}><option value="">—</option>${LANGUAGES.map((l) => `<option value="${l.code}" ${S.spokenLangs[i] === l.code ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>`).join('')}
    <button class="btn" id="wavBtn">${icon('Download', 16)} WAV</button>`;
}

function renderAll(): void {
  $('#srcLabel').textContent = S.sourceLabel;
  renderTools();
  renderCompose();
  syncMap();
  schedule();
}

// ---------------------------------------------------------------- applying sources

function applyDrill(key: string): void {
  const d = DRILLS.find((x) => x.key === key);
  if (!d) return;
  S.hazard = d.hazard;
  S.severity = d.severity;
  S.drill = true;
  S.zoneFromAlert = false;
  S.radiusM = 1300;
  S.zone = circlePolygon(S.center, S.radiusM, 10);
  S.places = demoPlaces(S.center).map(withId);
  S.messages = drillMessages(d.messages);
  S.selectedAlert = '';
  S.suggestion = null;
  S.sourceLabel = `Drill · ${d.title}`;
  map.setView(S.center, 13);
  renderAll();
}

function applyAlert(a: AlertItem): void {
  S.selectedAlert = a.id;
  S.suggestion = null;
  S.hazard = a.hazard;
  S.severity = a.severity;
  S.zone = a.zone;
  S.zoneFromAlert = true;
  S.center = a.center;
  S.messages = a.messages.slice();
  S.places = [];
  S.sourceLabel = `${a.source === 'nws' ? 'NWS' : 'USGS'} · ${a.title} · ${a.area}`;
  map.fitBounds(L.latLngBounds(a.zone.map((p) => L.latLng(p[0], p[1]))).pad(0.4));
  renderAll();
  void renderFeed();
  toast('Alert loaded. Add shelters on the map, or suggest real places from OpenStreetMap.');
}

async function suggest(): Promise<void> {
  const btn = document.getElementById('suggestBtn') as HTMLButtonElement | null;
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Asking OpenStreetMap…';
  }
  try {
    const found = await suggestPlaces(S.zone);
    if (!found.length) toast('No suitable places found nearby. Add them on the map.');
    else {
      S.places = found.slice(0, LIMITS.places).map(withId);
      toast(`Added ${found.length} real places from OpenStreetMap. Check they are open before broadcasting.`);
    }
  } catch (err) {
    toast(`OpenStreetMap lookup failed: ${(err as Error).message}`);
  }
  renderAll();
}

function locate(): void {
  if (!('geolocation' in navigator)) return toast('Location is not available in this browser.');
  navigator.geolocation.getCurrentPosition(
    (p) => {
      const c: LatLon = [p.coords.latitude, p.coords.longitude];
      moveZoneTo(c, true);
      map.setView(c, 13);
      toast('Moved the zone and places to your location.');
    },
    () => toast('Could not get your location.'),
    { timeout: 10000, maximumAge: 60000 },
  );
}

// ---------------------------------------------------------------- on air

let ctx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let playback: Playback | null = null;
let stopRequested = false;
let rafId = 0;

async function ensureAudio(): Promise<AudioContext> {
  if (!ctx) {
    ctx = new AudioContext();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.15;
    analyser.connect(ctx.destination);
    waterfall.setSource(analyser);
  }
  if (ctx.state === 'suspended') await ctx.resume();
  return ctx;
}

function summary(b: Bulletin, lang: Lang): string {
  return [`${severityName(b.severity, lang)}: ${hazardName(b.hazard, lang)}`, ...(b.drill ? [t('drill', lang)] : []), ...b.messages.map((m) => messageText(m, lang))].join('. ');
}

async function toggleAir(): Promise<void> {
  if (S.onAir) {
    stopRequested = true;
    playback?.stop();
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    return;
  }
  if (S.suggestion && !S.suggestion.reviewed) {
    toast('Tick “I reviewed every message” first.');
    return;
  }
  const c = await compose();
  if (!c) {
    toast(composeError || 'Fix the bulletin first.');
    return;
  }
  const ac = await ensureAudio();
  S.onAir = true;
  stopRequested = false;
  renderAir();
  waterfall.start();
  try {
    if (S.spoken) await speak('This is a DEAD AIR emergency data broadcast. Phones running Ghostlight, listen now.', 'en-US');
    if (stopRequested) return;
    playback = playSamples(ac, c.audio.samples, c.audio.sampleRate, analyser!);
    const startedAt = playback.startedAt;
    const tick = () => {
      renderTimeline(ac.currentTime - startedAt);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    await playback.done;
    cancelAnimationFrame(rafId);
    for (const lang of S.spokenLangs) {
      if (!S.spoken || stopRequested || !lang) continue;
      await speak(summary(c.decoded.bulletin, lang), langInfo(lang).tts);
    }
  } finally {
    cancelAnimationFrame(rafId);
    S.onAir = false;
    playback = null;
    renderAir();
    renderTimeline();
  }
}

async function downloadWav(): Promise<void> {
  const c = composed ?? (await compose());
  if (!c) return toast(composeError || 'Fix the bulletin first.');
  const url = URL.createObjectURL(encodeWav(c.audio.samples, c.audio.sampleRate));
  const a = document.createElement('a');
  a.href = url;
  a.download = `dead-air-bulletin-${c.bulletin.serial}.wav`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function showQr(): Promise<void> {
  const url = new URL('ghostlight.html', location.href).href;
  $('#qrSvg').innerHTML = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  $('#qrUrl').textContent = url;
  ($('#qrDialog') as HTMLDialogElement).showModal();
}

// ---------------------------------------------------------------- events

document.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('button');
  if (!el) return;
  const d = el.dataset;
  if (d.tab) {
    S.tab = d.tab as Tab;
    void renderFeed();
  } else if (d.drill) applyDrill(d.drill);
  else if (d.alert) {
    const a = alertsById.get(d.alert);
    if (a) applyAlert(a);
  } else if (d.add !== undefined) {
    const type = Number(d.add);
    S.addType = S.addType === type ? null : type;
    renderTools();
  } else if (d.sev !== undefined) {
    S.severity = Number(d.sev) as Severity;
    renderCompose();
    schedule();
  } else if (d.seal) {
    S.seal = d.seal as SealMode;
    renderCompose();
    schedule();
  } else if (d.speed) {
    S.speed = d.speed as Speed;
    renderCompose();
    schedule();
  } else if (d.rep) {
    S.repeats = Number(d.rep);
    renderCompose();
    schedule();
  } else if (d.rmmsg !== undefined) {
    S.messages.splice(Number(d.rmmsg), 1);
    if (S.suggestion) S.suggestion.edited = true;
    renderCompose();
    schedule();
  } else if (d.rmplace !== undefined) {
    S.places = S.places.filter((p) => p.id !== Number(d.rmplace));
    renderAll();
  } else if (d.flag && d.pid) {
    const p = S.places.find((x) => x.id === Number(d.pid));
    const key = d.flag as (typeof FLAG_DEFS)[number]['key'];
    if (p) {
      p[key] = !p[key];
      el.setAttribute('aria-pressed', String(p[key]));
      schedule();
    }
  } else
    switch (el.id) {
      case 'addMsgBtn':
        addMessage();
        break;
      case 'aiBtn':
        void aiSuggest();
        break;
      case 'suggestBtn':
        void suggest();
        break;
      case 'locateBtn':
        locate();
        break;
      case 'circleBtn':
        S.zoneFromAlert = false;
        S.zone = circlePolygon(S.center, S.radiusM, 10);
        renderAll();
        break;
      case 'airBtn':
        void toggleAir();
        break;
      case 'wavBtn':
        void downloadWav();
        break;
      case 'qrBtn':
        void showQr();
        break;
      case 'qrClose':
        ($('#qrDialog') as HTMLDialogElement).close();
        break;
    }
});

document.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement | HTMLSelectElement;
  if (el.id === 'aiReviewChk') {
    if (S.suggestion) S.suggestion.reviewed = (el as HTMLInputElement).checked;
    return;
  }
  if (el.id === 'hazardSel') S.hazard = Number(el.value);
  else if (el.id === 'drillChk') S.drill = (el as HTMLInputElement).checked;
  else if (el.id === 'phraseSel') return renderParamSlot();
  else if (el.id === 'validInp') S.validHours = Math.min(72, Math.max(1, Number(el.value) || 6));
  else if (el.id === 'nextInp') S.nextMinutes = Math.min(720, Math.max(0, Number(el.value) || 0));
  else if (el.id === 'spokenChk') {
    S.spoken = (el as HTMLInputElement).checked;
    renderAir();
    return;
  } else if (el.dataset.spoken !== undefined) {
    S.spokenLangs[Number(el.dataset.spoken)] = el.value as Lang | '';
    return;
  } else if (el.dataset.slot !== undefined) {
    S.previewLangs[Number(el.dataset.slot)] = el.value as Lang;
    store.set('st.preview', S.previewLangs);
    renderPreview();
    return;
  } else return;
  schedule();
});

document.addEventListener('input', (e) => {
  const el = e.target as HTMLInputElement;
  if (el.id === 'radiusInp') {
    S.radiusM = Number(el.value);
    $('#radiusVal').textContent = `${(S.radiusM / 1000).toFixed(1)} km`;
    S.zone = circlePolygon(S.center, S.radiusM, 10);
    zoneLayer.setLatLngs(S.zone);
    schedule();
  } else if (el.dataset.label) {
    const p = S.places.find((x) => x.id === Number(el.dataset.label));
    if (p) {
      p.label = el.value;
      schedule();
    }
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && S.addType !== null) {
    S.addType = null;
    renderTools();
  }
});

// Keep the composer's issued time fresh, and re-centre the map once fonts/layout settle.
setInterval(() => !S.onAir && schedule(), 60000);
setTimeout(() => map.invalidateSize(), 300);

renderAll();

// Is the on-device model there? Checking never downloads anything and needs no click.
void aiAvailability(chromeModel()).then((a) => {
  S.aiAvailable = a !== 'unavailable';
  if (S.aiAvailable) renderCompose();
});
renderAir();
void renderFeed();
