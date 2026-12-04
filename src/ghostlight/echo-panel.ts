// The "Check in" panel: after a bulletin, the person taps a status and a household size,
// and Ghostlight plays a tiny Echo packet (twice, with random waits) through the speaker.
// No names, no network. The panel element is persistent so re-rendering the bulletin keeps its state.

import { playSamples, type Playback } from '../shared/audio';
import { ECHO_MAX_HOUSEHOLD, ECHO_STATUSES, encodeEcho, minutesSince, newEchoId, quantizeLocation, type EchoPacket, type EchoStatus } from '../shared/echo';
import { buildEchoClip, echoSchedule } from '../shared/echo-tx';
import type { Modem } from '../shared/ggwave';
import { langInfo, t, type Lang, type UiKey } from '../shared/i18n';
import { icon } from '../shared/icons';
import { esc, store } from '../shared/ui/dom';

export const STATUS_ICON: Record<EchoStatus, string> = {
  safe: 'ShieldCheck',
  water: 'Droplet',
  food: 'Soup',
  medical: 'BriefcaseMedical',
  rescue: 'LifeBuoy',
};

export const statusKey = (s: EchoStatus) => `echo_${s}` as UiKey;

export interface EchoPanelContext {
  lang(): Lang;
  /** The bulletin on screen, or null. */
  bulletin(): { tag: number; issuedAt: number; drill: boolean } | null;
  /** Last known position, if the phone has one. */
  position(): [number, number] | null;
  /** Ask for a position once (resolves null if unavailable). */
  locate(): Promise<[number, number] | null>;
  /** Must be called from a tap so the browser lets audio start. */
  audio(): Promise<{ ctx: AudioContext; modem: Modem; out: AudioNode | undefined }>;
  /** Stop decoding our own speaker while sending. */
  muteListening(on: boolean): void;
}

type State = 'idle' | 'waiting' | 'sending' | 'sent' | 'error';

interface Saved {
  tag: number;
  id: number;
  status: EchoStatus | null;
  household: number;
  shareLocation: boolean;
}

const KEY = 'gl.echo';

const sleep = (ms: number, cancelled: () => boolean) =>
  new Promise<void>((resolve) => {
    const started = Date.now();
    const tick = () => (cancelled() || Date.now() - started >= ms ? resolve() : void setTimeout(tick, Math.min(100, ms)));
    tick();
  });

export function createEchoPanel(ctx: EchoPanelContext) {
  const root = document.createElement('section');
  root.className = 'card echo';
  root.id = 'echoPanel';
  const body = document.createElement('div');
  const live = document.createElement('p');
  live.className = 'echo-live';
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  root.append(body, live);

  let state: State = 'idle';
  let progressNote = '';
  let errorNote = '';
  let locNote = '';
  let cancelled = false;
  let playback: Playback | null = null;
  let saved: Saved | null = null;
  const geo = 'geolocation' in navigator;

  function load(): Saved | null {
    const b = ctx.bulletin();
    if (!b) return null;
    if (saved && saved.tag === b.tag) return saved;
    const s = store.get<Saved | null>(KEY, null);
    saved = s && s.tag === b.tag ? s : { tag: b.tag, id: newEchoId(), status: null, household: 1, shareLocation: false };
    store.set(KEY, saved);
    return saved;
  }
  const persist = () => saved && store.set(KEY, saved);

  function announce(msg: string): void {
    live.textContent = msg;
  }

  function setState(next: State, note = ''): void {
    state = next;
    progressNote = note;
    announce(note);
    render();
  }

  function render(): void {
    const L = ctx.lang();
    const s = load();
    const b = ctx.bulletin();
    root.hidden = !s || !b;
    if (!s || !b) return;
    root.dir = langInfo(L).dir;
    root.lang = L;
    const focusId = (document.activeElement as HTMLElement | null)?.dataset?.f;
    const busy = state === 'waiting' || state === 'sending';
    const place = s.shareLocation && geo ? t('echo_place_near', L) : t('echo_place_none', L);
    const summary = s.status ? t('echo_will_send', L, { status: t(statusKey(s.status), L), n: s.household, place }) : '';

    body.innerHTML = `
      ${b.drill ? `<p class="echo-drill">${icon('Megaphone', 18)} ${esc(t('drill', L))}</p>` : ''}
      <h2>${icon('Ear', 16)} ${esc(t('echo_title', L))}</h2>
      <p class="echo-intro">${esc(t('echo_intro', L))}</p>
      <div class="echo-field">
        <span class="echo-label" id="echoStatusLabel">${esc(t('echo_status_label', L))}</span>
        <div class="echo-statuses" role="radiogroup" aria-labelledby="echoStatusLabel">
          ${ECHO_STATUSES.map((st, i) => {
            const on = s.status === st;
            const tab = on || (!s.status && i === 0) ? 0 : -1;
            return `<button type="button" class="echo-status st-${st}" role="radio" aria-checked="${on}" tabindex="${tab}" data-f="st-${st}" data-status="${st}" ${busy ? 'disabled' : ''}>${icon(STATUS_ICON[st], 24)}<span>${esc(t(statusKey(st), L))}</span>${on ? `<span class="echo-tick">${icon('Check', 22)}</span>` : ''}</button>`;
          }).join('')}
        </div>
      </div>
      <div class="echo-field">
        <label class="echo-label" for="echoHousehold">${esc(t('echo_household', L))}</label>
        <div class="echo-stepper">
          <button type="button" class="btn" data-f="less" data-step="-1" aria-label="${esc(t('echo_household_less', L))}" ${busy || s.household <= 1 ? 'disabled' : ''}>${icon('Minus', 20)}</button>
          <input id="echoHousehold" data-f="household" type="number" inputmode="numeric" min="1" max="${ECHO_MAX_HOUSEHOLD}" step="1" value="${s.household}" ${busy ? 'disabled' : ''} />
          <button type="button" class="btn" data-f="more" data-step="1" aria-label="${esc(t('echo_household_more', L))}" ${busy || s.household >= ECHO_MAX_HOUSEHOLD ? 'disabled' : ''}>${icon('Plus', 20)}</button>
        </div>
      </div>
      ${
        geo
          ? `<label class="echo-switch"><input type="checkbox" role="switch" data-f="loc" ${s.shareLocation ? 'checked' : ''} ${busy ? 'disabled' : ''} /><span>${esc(t('echo_location', L))}</span></label>`
          : ''
      }
      <p class="echo-summary">${esc(summary)}</p>
      <p class="echo-privacy">${esc(t('echo_privacy', L))}</p>
      <div class="echo-actions">
        ${
          busy
            ? `<button type="button" class="btn" data-f="cancel" data-act="cancel">${icon('X', 20)} ${esc(t('echo_cancel', L))}</button>`
            : `<button type="button" class="btn btn-primary" data-f="send" data-act="send" ${s.status ? '' : 'disabled'}>${icon('Radio', 20)} ${esc(t(state === 'sent' ? 'echo_again' : 'echo_send', L))}</button>`
        }
      </div>
      <p class="echo-state ${state === 'error' ? 'bad' : ''}">${esc([locNote, state === 'error' ? errorNote : progressNote].filter(Boolean).join(' '))}</p>`;
    if (focusId) body.querySelector<HTMLElement>(`[data-f="${focusId}"]`)?.focus();
  }

  function choose(st: EchoStatus): void {
    const s = load();
    if (!s) return;
    s.status = st;
    persist();
    if (state === 'sent' || state === 'error') state = 'idle';
    render();
  }

  function setHousehold(n: number): void {
    const s = load();
    if (!s || !Number.isFinite(n)) return render();
    s.household = Math.max(1, Math.min(ECHO_MAX_HOUSEHOLD, Math.round(n)));
    persist();
    if (state === 'sent' || state === 'error') state = 'idle';
    render();
  }

  async function send(): Promise<void> {
    const s = load();
    const b = ctx.bulletin();
    if (!s || !b || !s.status || state === 'waiting' || state === 'sending') return;
    const L = ctx.lang();
    cancelled = false;
    locNote = '';
    setState('waiting', t('echo_waiting', L));
    ctx.muteListening(true);
    try {
      const audio = await ctx.audio(); // inside the tap, so the browser allows sound
      let location: EchoPacket['location'] = null;
      if (s.shareLocation && geo) {
        const pos = ctx.position() ?? (await ctx.locate());
        if (pos) location = quantizeLocation(pos[0], pos[1]);
        else {
          locNote = t('echo_location_failed', L);
          announce(locNote);
        }
      }
      const packet = encodeEcho({
        status: s.status,
        household: s.household,
        id: s.id,
        minutesSinceBulletin: minutesSince(b.issuedAt, Date.now()),
        drill: b.drill,
        location,
      });
      const clip = buildEchoClip(audio.modem, packet);
      const { firstDelayMs, gapMs } = echoSchedule(Math.random);
      await sleep(firstDelayMs, () => cancelled);
      for (let i = 1; i <= 2 && !cancelled; i++) {
        setState('sending', t('echo_sending', L, { i }));
        playback = playSamples(audio.ctx, clip, audio.modem.sampleRate, audio.out);
        await playback.done;
        playback = null;
        if (i === 1) {
          setState('waiting', t('echo_waiting', L));
          await sleep(gapMs, () => cancelled);
        }
      }
      if (cancelled) setState('idle');
      else setState('sent', t('echo_sent', L));
    } catch {
      errorNote = t('echo_failed', L);
      setState('error', errorNote);
    } finally {
      playback = null;
      ctx.muteListening(false);
    }
  }

  function cancel(): void {
    cancelled = true;
    playback?.stop();
  }

  root.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-status],[data-step],[data-act]');
    if (!el) return;
    if (el.dataset.status) choose(el.dataset.status as EchoStatus);
    else if (el.dataset.step) setHousehold((load()?.household ?? 1) + Number(el.dataset.step));
    else if (el.dataset.act === 'send') void send();
    else if (el.dataset.act === 'cancel') cancel();
  });
  root.addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.f === 'household') setHousehold(Number(el.value));
    if (el.dataset.f === 'loc') {
      const s = load();
      if (s) {
        s.shareLocation = el.checked;
        persist();
        if (state === 'sent') state = 'idle';
        render();
      }
    }
  });
  root.addEventListener('keydown', (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-status]');
    if (!el) return;
    const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    const rtl = langInfo(ctx.lang()).dir === 'rtl';
    let step = keys[e.key];
    if (!step) return;
    if (rtl && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) step = -step;
    e.preventDefault();
    const i = ECHO_STATUSES.indexOf(el.dataset.status as EchoStatus);
    const next = ECHO_STATUSES[(i + step + ECHO_STATUSES.length) % ECHO_STATUSES.length];
    choose(next);
    root.querySelector<HTMLElement>(`[data-status="${next}"]`)?.focus();
  });

  return {
    root,
    render,
    /** Facts the panel shows, for Read aloud. */
    speech(L: Lang): string {
      return `${t('echo_title', L)}. ${t('echo_intro', L)} ${t('echo_privacy', L)}`;
    },
  };
}
