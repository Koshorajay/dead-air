// Collector mode: this phone listens for Echo packets from other phones and keeps a list.
// Off by default. The list stays on this device; the only way out is "Export JSON".

import { classifyPayload } from '../shared/echo';
import { collectPayload } from '../shared/echo-collector';
import { EchoLog, exportEcho, summaryLine } from '../shared/echo-log';
import { langInfo, t, type Lang } from '../shared/i18n';
import { icon } from '../shared/icons';
import { downloadJson, echoFilename } from '../shared/ui/download';
import { esc } from '../shared/ui/dom';
import { statusKey } from './echo-panel';

const KEY = 'gl.echo-log';

export interface CollectorContext {
  lang(): Lang;
  /** Make sure the microphone is on. */
  ensureListening(): Promise<void>;
}

export function createCollector(ctx: CollectorContext) {
  const root = document.createElement('section');
  root.className = 'card collector';
  root.id = 'collector';
  const body = document.createElement('div');
  const live = document.createElement('p');
  live.className = 'echo-live';
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  root.append(body, live);

  let enabled = false;
  let saveFailed = false;
  let full = false;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  let log = new EchoLog();
  try {
    log = EchoLog.fromJSON(JSON.parse(localStorage.getItem(KEY) ?? '[]'));
  } catch {
    /* no saved list, or storage is blocked */
  }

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

  function render(): void {
    const L = ctx.lang();
    root.dir = langInfo(L).dir;
    root.lang = L;
    const s = log.summary();
    const focusId = (document.activeElement as HTMLElement | null)?.dataset?.f;
    const counts = summaryLine(s, (st, n) => t('echo_count', L, { status: t(statusKey(st), L), n }));
    body.innerHTML = `
      <h2>${icon('Ear', 16)} ${esc(t('echo_collect', L))}</h2>
      <label class="echo-switch"><input type="checkbox" role="switch" data-f="collect" ${enabled ? 'checked' : ''} /><span>${esc(t('echo_collect', L))}</span></label>
      <p class="echo-privacy">${esc(t('echo_collect_hint', L))}</p>
      ${
        s.total === 0
          ? `<p class="echo-summary">${esc(t('echo_empty', L))}</p>`
          : `<p class="echo-summary"><strong>${esc(t('echo_collected', L, { n: s.total, people: s.people }))}</strong><br>${esc(counts)}</p>
             <p class="echo-privacy">${icon('ShieldQuestionMark', 16)} ${esc(t('echo_unverified', L))}</p>`
      }
      ${full ? `<p class="echo-state bad">${esc(t('echo_list_full', L))}</p>` : ''}
      ${saveFailed ? `<p class="echo-state bad">${esc(t('echo_not_saved', L))}</p>` : ''}
      ${
        s.total === 0
          ? ''
          : `<div class="echo-actions">
        <button type="button" class="btn" data-f="export" data-act="export">${icon('Download', 20)} ${esc(t('echo_export', L))}</button>
        <button type="button" class="btn btn-ghost" data-f="clear" data-act="clear">${icon('Trash', 20)} ${esc(t('echo_clear', L))}</button>
      </div>`
      }`;
    if (focusId) body.querySelector<HTMLElement>(`[data-f="${focusId}"]`)?.focus();
  }

  root.addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.f !== 'collect') return;
    enabled = el.checked;
    if (enabled) void ctx.ensureListening();
    render();
  });
  root.addEventListener('click', (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'export') {
      const now = new Date();
      downloadJson(echoFilename(now), exportEcho(log, now));
    } else if (act === 'clear' && confirm(t('echo_clear_confirm', ctx.lang()))) {
      log.clear();
      full = false;
      save();
      render();
    }
  });

  return {
    root,
    render,
    get enabled() {
      return enabled;
    },
    /** Feed every decoded payload here. Bulletin frames are ignored. */
    handle(raw: Uint8Array): void {
      if (!enabled) return;
      const result = collectPayload(raw, log, Date.now());
      if (result === 'ignored' || result === 'duplicate' || result === 'stale') {
        if (result !== 'ignored') save();
        return;
      }
      if (result === 'full') {
        full = true;
        live.textContent = t('echo_list_full', ctx.lang());
        render();
        return;
      }
      const c = classifyPayload(raw);
      save();
      render();
      if (c.kind === 'echo') live.textContent = t('echo_new', ctx.lang(), { status: t(statusKey(c.packet.status), ctx.lang()), n: c.packet.household });
    },
  };
}
