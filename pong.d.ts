export type Tier = 'full' | 'lean' | 'minimal' | 'offline';

export type Reason =
  | 'first'
  | 'timing'
  | 'offline'
  | 'online'
  | 'connection-api'
  | 'connection-api-change';

export interface PongChange {
  t: number;
  tier: Tier;
  prev: Tier | null;
  /** Estimated bits per second of the path. Not bytes per second. */
  bps: number;
  /** Estimated time to first byte, in milliseconds. */
  rtt: number;
  reason: Reason;
  samples: number;
}

export interface PongSupport {
  /** PerformanceObserver resource entries are available. This is the signal Firefox and Safari use. */
  resourceTiming: boolean;
  /** navigator.connection exists. False in Firefox and Safari. Pong does not need it. */
  connectionApi: boolean;
  /** navigator.onLine exists. */
  onLine: boolean;
}

export interface PongConfig {
  /** Bits per second required for `full`. Default 1_200_000 (1.2 Mbps). */
  fullBps: number;
  /** Bits per second required for `lean`. Default 600_000 (600 kbps). */
  leanBps: number;
  /** Max round trip, in ms, still allowed for `full`. Default 700. */
  fullRtt: number;
  /** Max round trip, in ms, still allowed for `lean`. Default 2500. */
  leanRtt: number;
  /** Median window length. Default 5. */
  window: number;
  /** Agreeing reads required to move up. Default 3. */
  upSamples: number;
  /** Agreeing reads required to move down. Default 2. */
  downSamples: number;
  /** Quiet time, in ms, before an upgrade. Downgrades do not wait. Default 800. */
  minDwell: number;
  /** Ignore responses smaller than this many bytes. Default 8000. */
  minBytes: number;
  /** Clamp a single sample to this many bits per second. Default 50_000_000. */
  maxBps: number;
  /** Above this recent failure ratio, the tier cannot be `full`. Default 0.1. */
  lossCap: number;
  /** Failed requests inside five seconds that suggest the path is dead. Default 2. */
  offlineErrors: number;
  /**
   * When false (the default), navigator.connection is ignored.
   * Leave this off. In testing, seeding from effectiveType marked a 400 kbps path as 4g.
   */
  seedFromConnectionApi: boolean;
  /**
   * A response under minBytes is usable only when its transfer lasted at least this many milliseconds.
   * Default 150. A short tiny file can look like tens of megabits, so it stays ignored.
   */
  minTransfer: number;
  /**
   * When true, a poor tier that then goes quiet refetches the last modest URL the page already loaded.
   * Default false. One refetch per tier, after recheckAfter milliseconds with no sample.
   */
  recheck: boolean;
  /** Quiet time before that refetch. Default 12000. */
  recheckAfter: number;
  /** Do not refetch a URL whose body was larger than this. Default 262144. */
  recheckMax: number;
}

export interface PongIgnored {
  cache: number;
  tiny: number;
  opaque: number;
  unfinished: number;
}

export interface PongExplain {
  tier: Tier | null;
  bps: number;
  rtt: number;
  samples: number;
  ignored: PongIgnored;
  recheck?: boolean;
  /** One sentence you can print when the tier looks wrong. */
  text: string;
}

export interface Pong {
  readonly version: string;
  /** `null` until the first usable response. Treat null as "essential only". */
  readonly tier: Tier | null;
  /** Bits per second. 0 before the first sample. */
  readonly bps: number;
  /** Milliseconds to first byte. 0 before the first sample. */
  readonly rtt: number;
  readonly sampleCount: number;
  readonly support: PongSupport;
  readonly history: PongChange[];
  readonly config: Readonly<PongConfig>;
  on(fn: (change: PongChange) => void): () => void;
  configure(partial: Partial<PongConfig>): Readonly<PongConfig>;
  /** Why the tier is what it is, including responses that were ignored. */
  explain(): PongExplain;
}

declare const Pong: Pong;
export default Pong;
export { Pong };
