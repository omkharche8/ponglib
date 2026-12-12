/**
 * Pure tier math for Pong. No DOM, no network.
 * Rates are bits per second. A byte rate here would silently mis-classify.
 */

export var DEFAULTS = {
  fullBps: 1200000,
  leanBps: 600000,
  /**
   * Parsed so older configs still load. Time to first byte is recorded and
   * explained. It does not choose a tier.
   */
  fullRtt: 700,
  /** Parsed so older configs still load. Ignored when choosing a tier. */
  leanRtt: 2500,
  window: 5,
  upSamples: 3,
  downSamples: 2,
  minDwell: 800,
  minBytes: 8000,
  maxBps: 50000000,
  lossCap: 0.1,
  offlineErrors: 2,
  seedFromConnectionApi: false,
  /**
   * Retained so older configs still parse. A response under minBytes is
   * ignored no matter how long it took. minTransfer does not admit it.
   */
  minTransfer: 150,
  /** When true, one quiet poor tier may refetch the last modest URL the page already loaded. */
  recheck: false,
  recheckAfter: 12000,
  recheckMax: 262144
};

export var CONNECTION_SEED = {
  'slow-2g': 'minimal',
  '2g': 'minimal',
  '3g': 'lean',
  '4g': 'full'
};

export function rankOf(tier) {
  return tier === 'full' ? 3 : tier === 'lean' ? 2 : tier === 'minimal' ? 1 : tier === 'offline' ? 0 : -1;
}

export function median(values) {
  if (!values || !values.length) return 0;
  var b = values.slice().sort(function (x, y) { return x - y; });
  var mid = b.length >> 1;
  if (b.length % 2) return b[mid];
  return (b[mid - 1] + b[mid]) / 2;
}

export function normalizeConfig(partial) {
  var cfg = {};
  var key;
  for (key in DEFAULTS) cfg[key] = DEFAULTS[key];
  if (partial && typeof partial === 'object') {
    for (key in partial) {
      if (partial[key] == null || !Object.prototype.hasOwnProperty.call(DEFAULTS, key)) continue;
      if (typeof DEFAULTS[key] === 'boolean') cfg[key] = !!partial[key];
      else {
        var n = +partial[key];
        if (n === n && n >= 0) cfg[key] = n;
      }
    }
  }
  if (cfg.window < 1) cfg.window = 1;
  if (cfg.upSamples < 1) cfg.upSamples = 1;
  if (cfg.downSamples < 1) cfg.downSamples = 1;
  return cfg;
}

export function seedTier(effectiveType) {
  return CONNECTION_SEED[effectiveType] || null;
}

/**
 * A usable sample is a finished transfer of at least minBytes.
 * Cached and opaque entries report transferSize 0 and are skipped.
 * Size is encodedBodySize (compressed body) when the browser reports it,
 * otherwise transferSize. decodedBodySize is not a sample.
 * ttfb is responseStart minus startTime, the time to first byte.
 * A file under minBytes is ignored even when the transfer was slow,
 * so a long 2 KB file cannot pin the page on a tier.
 */
export function judge(entry, cfg) {
  if (!entry) return { ok: false, skip: 'unfinished' };
  var transfer = entry.transferSize;
  var encoded = entry.encodedBodySize || 0;
  if (typeof transfer === 'number' && transfer === 0) {
    return { ok: false, skip: encoded > 0 ? 'cache' : 'opaque' };
  }
  var size = encoded || transfer || 0;
  if (!size) return { ok: false, skip: 'opaque' };
  var start = entry.responseStart;
  var end = entry.responseEnd;
  if (!start || !(end > start)) return { ok: false, skip: 'unfinished' };
  var dur = end - start;
  if (size < cfg.minBytes) return { ok: false, skip: 'tiny' };
  var seconds = dur / 1000;
  var bps = size * 8 / seconds;
  if (!isFinite(bps) || bps <= 0) return { ok: false, skip: 'unfinished' };
  if (bps > cfg.maxBps) bps = cfg.maxBps;
  var ttfb = start - (entry.startTime || 0);
  if (!isFinite(ttfb) || ttfb < 0) ttfb = 0;
  return { ok: true, bps: bps, ttfb: ttfb, start: start, end: end, bytes: size };
}

export function readSample(entry, cfg) {
  var row = judge(entry, cfg);
  return row.ok ? row : null;
}

function combine(host, extra, cfg) {
  host.bytes = (host.bytes || 0) + (extra.bytes || 0);
  host.start = Math.min(host.start, extra.start);
  host.end = Math.max(host.end, extra.end);
  if (!host.ttfns) host.ttfns = [host.ttfb];
  host.ttfns.push(extra.ttfb);
  if (host.ttfns.length > 8) host.ttfns.shift();
  host.ttfb = median(host.ttfns);
  var sec = (host.end - host.start) / 1000;
  var bps = sec > 0 ? host.bytes * 8 / sec : host.bps;
  if (bps > cfg.maxBps) bps = cfg.maxBps;
  host.bps = bps;
}

/**
 * Overlapping transfers share one pipe. Fold them into a single sample
 * whose rate is the summed bytes over the union of their transfer intervals.
 * Sequential responses stay separate, so a lone file still means what it did.
 */
export function absorb(state, sample, now, cfg) {
  var host = null;
  var kept = [];
  var i;
  for (i = 0; i < state.recent.length; i++) {
    var row = state.recent[i];
    if (sample.start != null && row.start != null && sample.start < row.end && row.start < sample.end) {
      if (!host) host = row;
      else combine(host, row, cfg);
    } else kept.push(row);
  }
  if (!host) {
    pushSample(state, sample, now, cfg);
    return;
  }
  combine(host, sample, cfg);
  state.recent = kept;
  state.recent.push(host);
  while (state.recent.length > cfg.window) state.recent.shift();
  state.total += 1;
  state.lastOk = now;
  state.bps = median(state.recent.map(function (row) { return row.bps; }));
  state.rtt = median(state.recent.map(function (row) { return row.ttfb; }));
}

export function explainState(state, cfg) {
  var ignored = state.ignored || { cache: 0, tiny: 0, opaque: 0, unfinished: 0 };
  var stamp = state.lastOk || 0;
  var ei;
  var errs = state.errors || [];
  for (ei = 0; ei < errs.length; ei++) if (errs[ei].t > stamp) stamp = errs[ei].t;
  var loss = lossRatio(state, stamp, cfg);
  var withheld = state.tier === 'offline';
  var text = state.tier
    ? 'Tier ' + state.tier + ' from ' + state.total + ' samples at ' + Math.round(state.bps) + ' bps. Time to first byte is ' + Math.round(state.rtt) + ' ms, diagnostic only, not used for tiers.'
    : 'No usable sample yet.';
  if (withheld) text += ' Optional assets are withheld because requests failed. This is not a statement about the device.';
  var notes = [];
  if (ignored.cache) notes.push(ignored.cache + ' cached');
  if (ignored.tiny) notes.push(ignored.tiny + ' tiny or too short');
  if (ignored.opaque) notes.push(ignored.opaque + ' cross-origin');
  if (ignored.unfinished) notes.push(ignored.unfinished + ' unfinished');
  if (notes.length) text += ' Ignored ' + notes.join(', ') + '.';
  else if (!state.tier) text += ' Waiting for a response of at least ' + cfg.minBytes + ' encoded bytes.';
  return {
    tier: state.tier,
    bps: Math.round(state.bps),
    rtt: Math.round(state.rtt),
    samples: state.total,
    loss: loss,
    withheld: withheld,
    ignored: {
      cache: ignored.cache,
      tiny: ignored.tiny,
      opaque: ignored.opaque,
      unfinished: ignored.unfinished
    },
    text: text
  };
}

export function createState() {
  return {
    tier: null,
    bps: 0,
    rtt: 0,
    cand: null,
    candN: 0,
    changedAt: 0,
    recent: [],
    errors: [],
    lastOk: 0,
    total: 0,
    offlineAt: 0,
    history: [],
    ignored: { cache: 0, tiny: 0, opaque: 0, unfinished: 0 }
  };
}

export function pushSample(state, sample, now, cfg) {
  state.recent.push(sample);
  while (state.recent.length > cfg.window) state.recent.shift();
  state.total += 1;
  state.lastOk = now;
  state.bps = median(state.recent.map(function (row) { return row.bps; }));
  state.rtt = median(state.recent.map(function (row) { return row.ttfb; }));
}

export function noteFailure(state, now, online) {
  state.errors.push({ t: now, online: !!online });
  if (state.errors.length > 50) state.errors.shift();
}

export function noteOnline(state, now) {
  state.lastOk = now;
  state.errors.length = 0;
}

export function lossRatio(state, now, cfg) {
  var bad = 0;
  var list = state.errors;
  var i;
  for (i = list.length - 1; i >= 0 && i >= list.length - 8; i--) {
    var err = list[i];
    if (err.online && now - err.t < 15000) bad += 1;
  }
  var denom = Math.min(state.total, 8) + bad;
  if (!denom) return 0;
  return bad / denom;
}

/**
 * The stored tier name is still "offline". It means optional assets are
 * withheld because the page's own requests keep failing. It is not a claim
 * that the device has no connection. navigator.onLine is not consulted.
 * The only trigger is offlineErrors recent transport failures and a quiet
 * gap with no success.
 */
export function isOffline(state, now, onLine, cfg) {
  var bad = 0;
  var list = state.errors;
  var i;
  for (i = list.length - 1; i >= 0 && i >= list.length - 6; i--) {
    if (list[i].online && now - list[i].t < 5000) bad += 1;
  }
  return bad >= cfg.offlineErrors && (now - state.lastOk) >= 1500;
}

function tierFromRates(bps, rtt, cfg, lossy) {
  /* rtt stays on the sample as a diagnostic. A sample on a boundary takes the higher tier. */
  if (bps >= cfg.fullBps && !lossy) return 'full';
  if (bps >= cfg.leanBps) return 'lean';
  return 'minimal';
}

export function fastDownTier(state, cfg) {
  var need = cfg.downSamples;
  if (!state.tier || state.tier === 'offline') return null;
  if (state.recent.length < need) return null;
  var worst = null;
  var i;
  for (i = state.recent.length - need; i < state.recent.length; i++) {
    var sample = state.recent[i];
    var tier = tierFromRates(sample.bps, sample.ttfb, cfg, false);
    if (rankOf(tier) >= rankOf(state.tier)) return null;
    if (worst === null || rankOf(tier) < rankOf(worst)) worst = tier;
  }
  return worst;
}

export function wantTier(state, now, onLine, cfg) {
  if (isOffline(state, now, onLine, cfg)) return 'offline';
  if (!state.recent.length) return null;
  var lossy = lossRatio(state, now, cfg) > cfg.lossCap;
  return tierFromRates(state.bps, state.rtt, cfg, lossy);
}

function commit(state, tier, now, reason, cfg) {
  if (tier === state.tier) return null;
  var prev = state.tier;
  state.tier = tier;
  state.changedAt = now;
  state.cand = null;
  state.candN = 0;
  var rec = {
    t: Math.round(now),
    tier: tier,
    prev: prev,
    bps: Math.round(state.bps),
    rtt: Math.round(state.rtt),
    reason: reason,
    samples: state.total,
    loss: lossRatio(state, now, cfg),
    withheld: tier === 'offline'
  };
  state.history.push(rec);
  if (state.history.length > 500) state.history.shift();
  if (tier === 'offline') state.offlineAt = state.total;
  return rec;
}

/**
 * First evidence commits immediately.
 * Upgrades need upSamples agreeing reads and minDwell.
 * Downgrades need downSamples and no dwell.
 * Two raw samples that are both worse than the current tier downgrade
 * immediately, so a median full of older fast responses cannot hold a
 * dying path on the rich tier.
 * The withhold tier commits immediately. It means requests are failing,
 * not that the device is offline.
 */
export function step(state, now, onLine, cfg, trigger) {
  var want = wantTier(state, now, onLine, cfg);
  var fast = fastDownTier(state, cfg);
  if (want === 'offline') return commit(state, 'offline', now, 'offline', cfg);
  if (state.tier === 'offline') {
    if (state.total > state.offlineAt && want) return commit(state, want, now, 'timing', cfg);
    state.cand = null;
    state.candN = 0;
    return null;
  }
  if (fast && (want == null || rankOf(fast) < rankOf(want))) want = fast;
  if (!want || want === state.tier) {
    state.cand = null;
    state.candN = 0;
    return null;
  }
  var confirmedDown = fast && want === fast && state.tier && rankOf(want) < rankOf(state.tier);
  if (!state.tier || confirmedDown) {
    var immediate = !state.tier ? 'first' : (trigger === 'online' ? 'online' : 'timing');
    return commit(state, want, now, immediate, cfg);
  }
  if (want === state.cand) state.candN += 1;
  else {
    state.cand = want;
    state.candN = 1;
  }
  var down = rankOf(want) < rankOf(state.tier);
  var need = down ? cfg.downSamples : cfg.upSamples;
  var dwellOk = now - state.changedAt >= (down ? 0 : cfg.minDwell);
  if (state.candN >= need && dwellOk) {
    var reason = 'timing';
    if (trigger === 'online') reason = 'online';
    return commit(state, want, now, reason, cfg);
  }
  return null;
}
