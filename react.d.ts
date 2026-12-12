import type { Tier } from './pong.d.ts';

export interface PongSnapshot {
  /** `null` on the server and on the first client render. */
  tier: Tier | null;
  /** Bits per second. 0 before the first sample. */
  bps: number;
  /** Milliseconds to first byte. 0 before the first sample. */
  rtt: number;
}

/** Current path reading. The server snapshot is `{ tier: null, bps: 0, rtt: 0 }`. */
export function usePong(): PongSnapshot;
