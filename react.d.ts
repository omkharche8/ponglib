import type { Tier } from './pong.d.ts';

export interface PongSnapshot {
  /** `null` on the server and on the first client render. */
  tier: Tier | null;
  /** Bits per second. 0 before the first sample. */
  bps: number;
  /** Time to first byte, in milliseconds. Diagnostic only. 0 before the first sample. */
  rtt: number;
}

/** Current path reading. The server snapshot is `{ tier: null, bps: 0, rtt: 0 }`. */
export function usePong(): PongSnapshot;
