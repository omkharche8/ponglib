/**
 * Pure tier math for Pong. No DOM, no network.
 * Rates are bits per second. A byte rate here would silently mis-classify.
 */

export var DEFAULTS = {
  fullBps: 1200000,
  leanBps: 600000,
  fullRtt: 700,
  leanRtt: 2500,
  window: 5,
  upSamples: 3,
  downSamples: 2,
  minDwell: 800,
  minBytes: 8000,
  maxBps: 50000000,
  lossCap: 0.1,
  offlineErrors: 2,
  seedFromConnectionApi: false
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
 * Cached and opaque entries report transferSize 0 and are skipped:
 * no evidence is not a slow path, and a warm cache is not 50 Mbps.
 */
export function readSample(entry, cfg) {
  if (!entry) return null;
  var transfer = entry.transferSize;
  if (typeof transfer === 'number' && transfer === 0) return null;
  var size = entry.encodedBodySize || transfer || 0;
  if (!size || size < cfg.minBytes) return null;
  var start = entry.responseStart;
  var end = entry.responseEnd;
  if (!start || !(end > start)) return null;
  var seconds = (end - start) / 1000;
  var bps = size * 8 / seconds;
  if (!isFinite(bps) || bps <= 0) return null;
  if (bps > cfg.maxBps) bps = cfg.maxBps;
  var ttfb = start - (entry.startTime || 0);
  if (!isFinite(ttfb) || ttfb < 0) ttfb = 0;
  return { bps: bps, ttfb: ttfb };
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
    history: []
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

export function isOffline(state, now, onLine, cfg) {
  if (onLine === false) return true;
  var bad = 0;
  var list = state.errors;
  var i;
  for (i = list.length - 1; i >= 0 && i >= list.length - 6; i--) {
    if (now - list[i].t < 5000) bad += 1;
  }
  return bad >= cfg.offlineErrors && (now - state.lastOk) >= 1500;
}

function tierFromRates(bps, rtt, cfg, lossy) {
  if (bps >= cfg.fullBps && rtt <= cfg.fullRtt && !lossy) return 'full';
  if (bps >= cfg.leanBps && rtt <= cfg.leanRtt) return 'lean';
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

function commit(state, tier, now, reason) {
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
    samples: state.total
  };
  state.history.push(rec);
  if (state.history.length > 500) state.history.shift();
  return rec;
}

/**
 * First evidence commits immediately.
 * Upgrades need upSamples agreeing reads and minDwell.
 * Downgrades need downSamples and no dwell.
 * Two raw samples that are both worse than the current tier downgrade
 * immediately, so a median full of older fast responses cannot hold a
 * dying path on the rich tier.
 * Offline commits immediately. It is the blank-screen case.
 */
export function step(state, now, onLine, cfg, trigger) {
  var want = wantTier(state, now, onLine, cfg);
  var fast = fastDownTier(state, cfg);
  if (want === 'offline') return commit(state, 'offline', now, 'offline');
  if (fast && (want == null || rankOf(fast) < rankOf(want))) want = fast;
  if (!want || want === state.tier) {
    state.cand = null;
    state.candN = 0;
    return null;
  }
  var confirmedDown = fast && want === fast && state.tier && rankOf(want) < rankOf(state.tier);
  if (!state.tier || confirmedDown) {
    var immediate = !state.tier ? 'first' : (trigger === 'online' ? 'online' : 'timing');
    return commit(state, want, now, immediate);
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
    return commit(state, want, now, reason);
  }
  return null;
}
