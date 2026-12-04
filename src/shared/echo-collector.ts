// One routing rule shared by Ghostlight and the Station: only Echo packets reach the check-in list.
// Bulletin frames and unknown payloads are ignored here (Ghostlight's bulletin path handles frames).

import { classifyPayload } from './echo';
import type { AddResult, EchoLog } from './echo-log';

export function collectPayload(raw: Uint8Array, log: EchoLog, now: number): AddResult | 'ignored' {
  const c = classifyPayload(raw);
  return c.kind === 'echo' ? log.add(c.packet, now) : 'ignored';
}
