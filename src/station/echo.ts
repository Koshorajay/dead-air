// Station: collect Echo check-ins from the laptop microphone, show them on the map and in a summary,
// and export them as JSON. Station UI text is English only today; status names come from ui.json.

import L from 'leaflet';
import { classifyPayload, type EchoStatus } from '../shared/echo';
import { collectPayload } from '../shared/echo-collector';
import { ECHO_URGENCY, EchoLog, exportEcho, summaryLine, type CheckIn } from '../shared/echo-log';
import { Modem } from '../shared/ggwave';
import { formatAgo, t, type UiKey } from '../shared/i18n';
import { icon } from '../shared/icons';
import { $, esc, toast } from '../shared/ui/dom';
import { downloadJson, echoFilename } from '../shared/ui/download';

const KEY = 'st.echo-log';
const MAX_MARKERS = 1000;
const name = (s: EchoStatus) => t(`echo_${s}` as UiKey, 'en');

const STATUS_STYLE: Record<EchoStatus, { color: string; letter: string; shape: string; icon: string }> = {
  rescue: { color: '#d32f2f', letter: 'R', icon: 'LifeBuoy', shape: '<polygon points="10,2 22,2 30,10 30,22 22,30 10,30 2,22 2,10"/>' },
  medical: { color: '#e65100', letter: 'M', icon: 'BriefcaseMedical', shape: '<polygon points="11,2 21,2 21,11 30,11 30,21 21,21 21,30 11,30 11,21 2,21 2,11 11,11"/>' },
  water: { color: '#1565c0', letter: 'W', icon: 'Droplet', shape: '<path d="M16 1 C22 10 29 15 29 21 A13 11 0 0 1 3 21 C3 15 10 10 16 1 Z"/>' },
  food: { color: '#6a1b9a', letter: 'F', icon: 'Soup', shape: '<rect x="3" y="3" width="26" height="26" rx="3"/>' },
  safe: { color: '#2e7d32', letter: 'S', icon: 'ShieldCheck', shape: '<circle cx="16" cy="16" r="13"/>' },
};

export function markerIcon(status: EchoStatus): L.DivIcon {
  const s = STATUS_STYLE[status];
  const y = status === 'water' ? 24 : 21;
  return L.divIcon({
    className: 'echo-pin-wrap',
    html: `<svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><g fill="${s.color}" stroke="#fff" stroke-width="2" stroke-linejoin="round">${s.shape}</g><text x="16" y="${y}" text-anchor="middle" font-size="15" font-weight="700" fill="#fff" font-family="system-ui,sans-serif">${s.letter}</text></svg>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    popupAnchor: [0, -14],
  });
}

export interface StationEcho {
  /** Call when ON AIR changes, so listening pauses. */
  onAirChanged(): void;
}

export function mountEcho(opts: { host: HTMLElement; map: L.Map; isOnAir: () => boolean }): StationEcho {
  const { host, map, isOnAir } = opts;
  let log = new EchoLog();
  try {
    log = EchoLog.fromJSON(JSON.parse(localStorage.getItem(KEY) ?? '[]'));
  } catch {
    /* nothing saved, or storage blocked */
  }
  let saveFailed = false;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let filter: EchoStatus | 'all' = 'all';
  let listening = false;
  let micError = '';
  let full = false;
  let stream: MediaStream | null = null;
  let nodes: AudioNode[] = [];
  let ac: AudioContext | null = null;
  let rx: Modem | null = null;

  host.innerHTML = `<section class="echo-st" id="echoSt" aria-labelledby="echoStTitle">
    <h2 id="echoStTitle">${icon('Ear', 16)} Check-ins</h2>
    <label class="echo-sw"><input type="checkbox" role="switch" id="echoListen" /> <span>Listen for check-ins</span></label>
    <p class="hint" id="echoHint" style="padding:0"></p>
    <div id="echoBody"></div>
    <p class="echo-live" id="echoLive" role="status" aria-live="polite"></p>
  </section>`;
  const layer = L.layerGroup().addTo(map);

  function save(): void {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(KEY, JSON.stringify(log.toJSON()));
        saveFailed = false;
      } catch {
        saveFailed = true;
        render();
      }
    }, 1000);
  }

  function popup(c: CheckIn): string {
    return `<strong>${esc(name(c.status))}</strong><br>People: ${c.household}${c.drill ? '<br>Drill' : ''}<br>${esc(t('echo_unverified', 'en'))}<br>Heard ${c.heard} ${c.heard === 1 ? 'time' : 'times'}, ${esc(formatAgo(c.lastHeardAt, Date.now(), 'en'))}`;
  }

  function drawMarkers(): { shown: number; located: number } {
    layer.clearLayers();
    const located = log
      .list()
      .filter((c) => c.location && (filter === 'all' || c.status === filter))
      .sort((a, b) => ECHO_URGENCY.indexOf(a.status) - ECHO_URGENCY.indexOf(b.status) || a.firstHeardAt - b.firstHeardAt);
    for (const c of located.slice(0, MAX_MARKERS)) {
      L.marker([c.location!.lat, c.location!.lon], { icon: markerIcon(c.status), title: `${name(c.status)}, ${c.household} people` })
        .bindPopup(popup(c))
        .addTo(layer);
    }
    return { shown: Math.min(located.length, MAX_MARKERS), located: located.length };
  }

  function render(): void {
    const s = log.summary();
    const { shown, located } = drawMarkers();
    $('#echoHint').textContent = isOnAir() ? 'Not listening while on air.' : listening ? 'Listening. Counts are at least what was heard.' : 'Uses this computer’s microphone. Off by default.';
    ($('#echoListen') as HTMLInputElement).checked = listening;
    const focusId = (document.activeElement as HTMLElement | null)?.dataset?.f;
    const counts = summaryLine(s, (st, n) => t('echo_count', 'en', { status: name(st), n }));
    $('#echoBody').innerHTML = `
      ${micError ? `<p class="echo-bad">${esc(micError)}</p>` : ''}
      ${
        s.total === 0
          ? `<p>${esc(t('echo_empty', 'en'))}</p>`
          : `<p class="echo-total"><strong>${esc(t('echo_collected', 'en', { n: s.total, people: s.people }))}</strong></p>
             <p>${esc(counts)}</p>
             <p class="hint" style="padding:0">${icon('ShieldQuestionMark', 14)} ${esc(t('echo_unverified', 'en'))}</p>
             <div class="echo-filter" role="group" aria-label="Filter by status">
               <button type="button" class="chip" data-f="f-all" data-filter="all" aria-pressed="${filter === 'all'}">All ${s.total}${filter === 'all' ? ` ${icon('Check', 14)}` : ''}</button>
               ${ECHO_URGENCY.map((st) => `<button type="button" class="chip" data-f="f-${st}" data-filter="${st}" aria-pressed="${filter === st}">${icon(STATUS_STYLE[st].icon, 14)} ${esc(name(st))} ${s.byStatus[st]}${filter === st ? ` ${icon('Check', 14)}` : ''}</button>`).join('')}
             </div>
             ${s.withoutLocation ? `<p class="hint" style="padding:0">${s.withoutLocation} without location (not on the map)</p>` : ''}
             ${located > MAX_MARKERS ? `<p class="hint" style="padding:0">Showing ${shown} of ${located} on the map</p>` : ''}
             <div class="echo-btns">
               <button type="button" class="btn" data-f="zoom" data-act="zoom" ${located ? '' : 'disabled'}>${icon('Crosshair', 16)} Zoom to check-ins</button>
               <button type="button" class="btn" data-f="export" data-act="export">${icon('Download', 16)} ${esc(t('echo_export', 'en'))}</button>
               <button type="button" class="btn btn-ghost" data-f="clear" data-act="clear">${icon('Trash', 16)} ${esc(t('echo_clear', 'en'))}</button>
             </div>`
      }
      ${full ? `<p class="echo-bad">${esc(t('echo_list_full', 'en'))}</p>` : ''}
      ${saveFailed ? `<p class="echo-bad">${esc(t('echo_not_saved', 'en'))}</p>` : ''}`;
    if (focusId) $('#echoBody').querySelector<HTMLElement>(`[data-f="${focusId}"]`)?.focus();
  }

  function announce(msg: string): void {
    $('#echoLive').textContent = msg;
  }

  function onPayload(raw: Uint8Array): void {
    if (isOnAir()) return;
    const result = collectPayload(raw, log, Date.now());
    if (result === 'ignored') return;
    if (result === 'full') {
      full = true;
      announce(t('echo_list_full', 'en'));
    } else if (result === 'added' || result === 'updated') {
      const c = classifyPayload(raw);
      if (c.kind === 'echo') announce(t('echo_new', 'en', { status: name(c.packet.status), n: c.packet.household }));
    }
    save();
    render();
  }

  async function start(): Promise<void> {
    micError = '';
    if (!navigator.mediaDevices?.getUserMedia) {
      micError = 'This browser cannot use the microphone.';
      return render();
    }
    try {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ac = new AC();
      if (ac.state === 'suspended') await ac.resume();
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      rx = await Modem.create(ac.sampleRate);
      const src = ac.createMediaStreamSource(stream);
      const proc = ac.createScriptProcessor(1024, 1, 1);
      const mute = ac.createGain();
      mute.gain.value = 0;
      src.connect(proc);
      proc.connect(mute);
      mute.connect(ac.destination);
      proc.onaudioprocess = (ev) => {
        if (isOnAir() || !rx) return;
        const payload = rx.decode(ev.inputBuffer.getChannelData(0));
        if (payload) onPayload(payload);
      };
      nodes = [src, proc, mute];
      listening = true;
    } catch (err) {
      listening = false;
      micError = err instanceof DOMException && err.name === 'NotAllowedError' ? 'Microphone is blocked. Allow it in the browser settings, then switch listening on again.' : 'Could not start the microphone.';
      await stop();
    }
    render();
  }

  async function stop(): Promise<void> {
    stream?.getTracks().forEach((tr) => tr.stop());
    stream = null;
    for (const n of nodes) {
      try {
        n.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    nodes = [];
    try {
      await ac?.close();
    } catch {
      /* already closed */
    }
    ac = null;
    listening = false;
  }

  host.addEventListener('change', (e) => {
    if ((e.target as HTMLElement).id !== 'echoListen') return;
    void ((e.target as HTMLInputElement).checked ? start() : stop().then(render));
  });
  host.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-filter],[data-act]');
    if (!el) return;
    if (el.dataset.filter) {
      filter = el.dataset.filter as EchoStatus | 'all';
      render();
    } else if (el.dataset.act === 'export') {
      const now = new Date();
      downloadJson(echoFilename(now), exportEcho(log, now));
    } else if (el.dataset.act === 'clear') {
      if (confirm(t('echo_clear_confirm', 'en'))) {
        log.clear();
        full = false;
        filter = 'all';
        save();
        render();
      }
    } else if (el.dataset.act === 'zoom') {
      const pts = log.list().filter((c) => c.location && (filter === 'all' || c.status === filter)).map((c) => [c.location!.lat, c.location!.lon] as [number, number]);
      if (pts.length) map.fitBounds(L.latLngBounds(pts).pad(0.3), { maxZoom: 16 });
      else toast('No check-ins with a location yet.');
    }
  });

  render();
  return { onAirChanged: render };
}
