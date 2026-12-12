/**
 * Browser wiring. The classifier never asks the network for a test file.
 * Firefox and Safari have no navigator.connection. That is the primary path:
 * Resource Timing plus failed requests plus online/offline. The connection
 * API is reported on support and is not allowed to set the tier unless
 * seedFromConnectionApi is turned on deliberately.
 */

import {
  DEFAULTS,
  absorb,
  createState,
  explainState,
  isOffline,
  judge,
  lossRatio,
  normalizeConfig,
  noteFailure,
  noteOnline,
  seedTier,
  step
} from './classify.mjs';

function inertApi() {
  return {
    version: '1.0.3',
    tier: null,
    bps: 0,
    rtt: 0,
    sampleCount: 0,
    history: [],
    support: { resourceTiming: false, connectionApi: false, onLine: false },
    config: normalizeConfig(),
    on: function () { return function () {}; },
    configure: function (partial) { return normalizeConfig(partial); },
    explain: function () {
      return explainState({ tier: null, bps: 0, rtt: 0, total: 0, ignored: { cache: 0, tiny: 0, opaque: 0, unfinished: 0 } }, normalizeConfig());
    }
  };
}

export function attach(root) {
  try {
    if (!root || !root.document || !root.document.documentElement) return inertApi();
    if (root.Pong && root.Pong.version) return root.Pong;
    return install(root);
  } catch (err) {
    return inertApi();
  }
}

function install(root) {
  var doc = root.document;
  var state = createState();
  var cfg = readInitialConfig(root, doc);
  var listeners = [];
  var seen = [];
  var holdTrim = false;
  var hasRT = false;
  var own = '';
  var quietTimer = 0;
  var recheckTimer = 0;
  var recheckUrl = '';
  var recheckMark = '';
  var recheckAttempt = 0;
  var released = false;

  try {
    if (doc.currentScript && doc.currentScript.src) own = String(doc.currentScript.src);
  } catch (err) { /* currentScript can throw in detached documents */ }

  function now() {
    try {
      if (root.performance && typeof root.performance.now === 'function') return root.performance.now();
    } catch (err) { /* fall through */ }
    return Date.now();
  }

  function line() {
    try { return root.navigator.onLine !== false; }
    catch (err) { return true; }
  }

  function notify(rec) {
    if (!rec) return;
    var ev = { type: 'pong:change', detail: rec };
    try { ev = new root.CustomEvent('pong:change', { detail: rec }); }
    catch (err) { /* CustomEvent missing: dispatch the plain object */ }
    try { root.dispatchEvent(ev); }
    catch (err) { /* no event target */ }
    var list = listeners.slice();
    var i;
    for (i = 0; i < list.length; i++) {
      try { list[i](rec); }
      catch (err) { /* a listener must not break classification */ }
    }
  }

  function publish(rec) {
    if (!rec) return;
    if (rec.loss == null) rec.loss = lossRatio(state, now(), cfg);
    rec.withheld = rec.tier === 'offline';
    try { doc.documentElement.setAttribute('data-pong', rec.tier); }
    catch (err) { /* attribute is best-effort */ }
    notify(rec);
    armNodes(rec.tier);
    armRecheck();
  }

  function runStep(trigger) {
    publish(step(state, now(), line(), cfg, trigger));
  }

  function fresh(entry) {
    var key = String(entry && entry.startTime) + '|' + String(entry && entry.name) + '|' + String(entry && entry.responseEnd);
    var i;
    for (i = seen.length - 1; i >= 0; i--) if (seen[i] === key) return false;
    seen.push(key);
    return true;
  }

  function trimSeen() {
    if (holdTrim) return;
    if (seen.length > 400) seen.splice(0, seen.length - 400);
  }

  function isPageUrl(url) {
    var text = String(url || '');
    if (text.indexOf('http') !== 0) return false;
    var loc = null;
    try { loc = root.location; }
    catch (err) { loc = null; }
    if (!loc || !loc.origin) return true;
    try {
      var URLCtor = root.URL;
      if (typeof URLCtor !== 'function') return false;
      return new URLCtor(text, loc.href).origin === loc.origin;
    } catch (err) { return false; }
  }

  function take(entries) {
    var list = entries || [];
    var any = false;
    var beforeBps = state.bps;
    var beforeRtt = state.rtt;
    var t = now();
    var i;
    for (i = 0; i < list.length; i++) {
      var entry = list[i];
      if (!entry || !fresh(entry)) continue;
      if (own && entry.name === own) continue;
      var judged = judge(entry, cfg);
      if (!judged.ok) {
        if (state.ignored[judged.skip] != null) state.ignored[judged.skip] += 1;
        continue;
      }
      absorb(state, judged, t, cfg);
      if (judged.bytes <= cfg.recheckMax && isPageUrl(entry.name)) recheckUrl = String(entry.name);
      any = true;
    }
    trimSeen();
    if (any) {
      clearQuiet();
      clearRecheck();
      var rec = step(state, t, line(), cfg, 'timing');
      if (rec) publish(rec);
      else if (state.bps !== beforeBps || state.rtt !== beforeRtt) {
        notify({
          t: Math.round(t),
          tier: state.tier,
          prev: state.tier,
          bps: Math.round(state.bps),
          rtt: Math.round(state.rtt),
          reason: 'timing',
          samples: state.total,
          loss: lossRatio(state, t, cfg),
          withheld: state.tier === 'offline'
        });
        armRecheck();
      } else armRecheck();
    }
  }

  function rankOf(tier) {
    return tier === 'full' ? 3 : tier === 'lean' ? 2 : tier === 'minimal' ? 1 : 0;
  }

  function consider(node, have) {
    if (!node || !node.getAttribute || node.getAttribute('data-pong-armed')) return;
    var min = node.getAttribute('data-pong-min') || 'full';
    var need = min === 'minimal' ? 1 : min === 'lean' ? 2 : 3;
    if (have < need) return;
    var url = node.getAttribute('data-pong-src');
    var srcset = node.getAttribute('data-pong-srcset');
    if (!url && !srcset) return;
    try { place(node, url, srcset); }
    catch (err) { return; }
    try { node.setAttribute('data-pong-armed', '1'); }
    catch (err) { /* the URL is placed; a later pass can set the flag */ }
  }

  function gatedList(rootNode) {
    var scope = rootNode && rootNode.querySelectorAll ? rootNode : doc;
    try { return scope.querySelectorAll('[data-pong-src], [data-pong-srcset]'); }
    catch (err) { return []; }
  }

  function releaseOne(node) {
    if (!node || !node.getAttribute || node.getAttribute('data-pong-armed')) return;
    var url = node.getAttribute('data-pong-src');
    var srcset = node.getAttribute('data-pong-srcset');
    if (!url && !srcset) return;
    try { place(node, url, srcset); }
    catch (err) { return; }
    try { node.setAttribute('data-pong-armed', '1'); }
    catch (err) { /* the URL is placed */ }
  }

  function releaseTree(node) {
    if (!node) return;
    if (node.getAttribute) releaseOne(node);
    var inner = gatedList(node);
    var i;
    for (i = 0; i < inner.length; i++) releaseOne(inner[i]);
  }

  function releaseAll() {
    if (state.tier) return;
    released = true;
    var nodes = gatedList(null);
    var i;
    for (i = 0; i < nodes.length; i++) releaseOne(nodes[i]);
  }

  function armNodes(tier) {
    if (!doc.querySelectorAll) return;
    if (!tier) {
      if (released) releaseAll();
      return;
    }
    var have = rankOf(tier);
    if (!have) return;
    var nodes = gatedList(null);
    var i;
    for (i = 0; i < nodes.length; i++) consider(nodes[i], have);
  }

  function armTree(node, have) {
    if (!node || (!node.getAttribute && !node.querySelectorAll)) return;
    if (!state.tier) {
      if (released) releaseTree(node);
      return;
    }
    if (node.getAttribute) consider(node, have);
    var inner = gatedList(node);
    var i;
    for (i = 0; i < inner.length; i++) consider(inner[i], have);
  }

  function place(node, url, srcset) {
    var sizes = node.getAttribute('data-pong-sizes');
    if (sizes) node.setAttribute('sizes', sizes);
    if (srcset) node.setAttribute('srcset', srcset);
    if (!url) return;
    var tag = String(node.tagName || '').toUpperCase();
    if (tag === 'LINK') {
      node.setAttribute('href', url);
      return;
    }
    if (tag === 'SOURCE') {
      var parent = node.parentNode;
      var picture = parent && String(parent.tagName || '').toUpperCase() === 'PICTURE';
      if (picture) {
        if (!srcset) node.setAttribute('srcset', url);
        return;
      }
    }
    node.setAttribute('src', url);
  }

  function clearRecheck() {
    recheckAttempt = 0;
    if (!recheckTimer) return;
    try { root.clearTimeout(recheckTimer); }
    catch (err) { /* no clearTimeout */ }
    recheckTimer = 0;
  }

  function scheduleRecheck(offlineRecovery) {
    if (!cfg.recheck || typeof root.setTimeout !== 'function' || !recheckUrl || recheckTimer) return;
    if (recheckAttempt >= 4) return;
    var wait = cfg.recheckAfter;
    var n;
    for (n = 0; n < recheckAttempt; n++) {
      wait = wait * 2;
      if (wait > 60000) wait = 60000;
    }
    try {
      recheckTimer = root.setTimeout(function () {
        recheckTimer = 0;
        if (!cfg.recheck || !recheckUrl || !state.tier || state.tier === 'full') return;
        if (state.tier === 'offline') {
          if (!line()) return;
        } else if (recheckMark === state.tier) return;
        if (!offlineRecovery) recheckMark = state.tier;
        recheckAttempt += 1;
        var url = recheckUrl;
        try {
          var pending = root.fetch(url, { cache: 'reload', credentials: 'same-origin' });
          if (pending && typeof pending.then === 'function') {
            pending.then(function (res) {
              if (res && typeof res.arrayBuffer === 'function') return res.arrayBuffer();
            }, function () {
              if (state.tier === 'offline' && line()) scheduleRecheck(true);
            });
          }
        } catch (err) {
          if (state.tier === 'offline' && line()) scheduleRecheck(true);
        }
      }, wait);
    } catch (err) { recheckTimer = 0; }
  }

  function armRecheck() {
    if (!cfg.recheck || typeof root.setTimeout !== 'function') {
      clearRecheck();
      return;
    }
    if (!state.tier || state.tier === 'full') {
      recheckMark = '';
      clearRecheck();
      return;
    }
    if (state.tier === 'offline') {
      if (!line() || !recheckUrl) {
        clearRecheck();
        return;
      }
      scheduleRecheck(true);
      return;
    }
    if (!recheckUrl || recheckMark === state.tier) return;
    scheduleRecheck(false);
  }

  function clearQuiet() {
    if (!quietTimer) return;
    try { root.clearTimeout(quietTimer); }
    catch (err) { /* no clearTimeout */ }
    quietTimer = 0;
  }

  function armQuiet() {
    if (quietTimer || typeof root.setTimeout !== 'function') return;
    var wait = 1500 - (now() - state.lastOk);
    if (wait < 0) wait = 0;
    try {
      quietTimer = root.setTimeout(function () {
        quietTimer = 0;
        var t = now();
        if (isOffline(state, t, line(), cfg)) publish(step(state, t, line(), cfg, 'offline'));
      }, wait);
    } catch (err) { quietTimer = 0; }
  }

  function fail(onlineAtStart) {
    var online = onlineAtStart;
    if (online !== true && online !== false) {
      try { online = root.navigator.onLine !== false; }
      catch (err) { online = true; }
    }
    noteFailure(state, now(), online);
    runStep('timing');
    armQuiet();
  }

  wrapFetch(root, fail);
  wrapXHR(root, fail);

  try {
    root.addEventListener('offline', function () {
      clearRecheck();
    });
    root.addEventListener('online', function () {
      noteOnline(state, now());
      runStep('online');
      armRecheck();
    });
    root.addEventListener('load', function () { releaseAll(); });
    try { if (doc.readyState === 'complete') releaseAll(); }
    catch (err) { /* readyState is optional */ }
  } catch (err) { /* no window events */ }

  if (root.PerformanceObserver) {
    try {
      holdTrim = true;
      var obs = new root.PerformanceObserver(function (list) {
        holdTrim = false;
        try { take(list.getEntries()); }
        catch (err) { /* a bad entry must not kill the observer */ }
      });
      try {
        obs.observe({ type: 'resource', buffered: true });
      } catch (err) {
        obs.observe({ entryTypes: ['resource'] });
      }
      hasRT = true;
    } catch (err) { hasRT = false; }
  }

  try {
    if (root.performance && typeof root.performance.getEntriesByType === 'function') {
      take(root.performance.getEntriesByType('resource'));
    }
  } catch (err) { /* timing buffer unreadable */ }

  if (cfg.seedFromConnectionApi) applySeed(root, state, cfg, now, publish);

  try { runStep('timing'); }
  catch (err) { /* already classified or the document cannot listen */ }

  var api = {
    version: '1.0.3',
    get tier() { return state.tier; },
    get bps() { return state.bps; },
    get rtt() { return state.rtt; },
    get sampleCount() { return state.total; },
    get history() { return state.history.slice(); },
    get support() {
      var conn = false;
      var onlineApi = false;
      try { conn = !!root.navigator.connection; }
      catch (err) { conn = false; }
      try { onlineApi = typeof root.navigator.onLine === 'boolean'; }
      catch (err) { onlineApi = false; }
      return { resourceTiming: hasRT, connectionApi: conn, onLine: onlineApi };
    },
    get config() { return normalizeConfig(cfg); },
    on: function (fn) {
      if (typeof fn !== 'function') return function () {};
      listeners.push(fn);
      return function () {
        var i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    configure: function (partial) {
      cfg = normalizeConfig(Object.assign(normalizeConfig(cfg), partial || {}));
      runStep('timing');
      armNodes(state.tier);
      armRecheck();
      return normalizeConfig(cfg);
    },
    explain: function () {
      var report = explainState(state, cfg);
      if (!state.tier && released) {
        report.text = 'No reliable measurement. Gated assets were released on load.';
        report.released = true;
      }
      report.recheck = !!cfg.recheck;
      if (cfg.recheck && recheckUrl && state.tier && state.tier !== 'full' && state.tier !== 'offline') {
        report.text += recheckMark === state.tier
          ? ' Rechecked the last page URL once.'
          : ' Will recheck the last page URL after a quiet stretch.';
      }
      return report;
    }
  };

  try { armNodes(state.tier); }
  catch (err) { /* loader is best-effort */ }

  if (root.MutationObserver && doc.documentElement) {
    try {
      var mo = new root.MutationObserver(function (records) {
        var have = rankOf(state.tier);
        if (!have) return;
        var list = records || [];
        var i;
        var j;
        for (i = 0; i < list.length; i++) {
          var added = list[i] && list[i].addedNodes;
          if (!added) continue;
          for (j = 0; j < added.length; j++) armTree(added[j], have);
        }
      });
      mo.observe(doc.documentElement, { childList: true, subtree: true });
    } catch (err) { /* the document cannot be observed */ }
  }

  try { root.Pong = api; }
  catch (err) { /* a frozen global still gets the return value */ }
  return api;
}

function readInitialConfig(root, doc) {
  var partial = {};
  try {
    if (root.PONG_CONFIG && typeof root.PONG_CONFIG === 'object') partial = Object.assign(partial, root.PONG_CONFIG);
  } catch (err) { /* config is optional */ }
  try {
    var script = doc.currentScript;
    var raw = script && script.getAttribute && script.getAttribute('data-config');
    if (raw) partial = Object.assign(partial, JSON.parse(raw));
    if (script && script.hasAttribute && script.hasAttribute('data-pong-recheck')) partial.recheck = true;
  } catch (err) { /* bad JSON does not break the page */ }
  return normalizeConfig(partial);
}

function applySeed(root, state, cfg, now, publish) {
  var conn = null;
  try { conn = root.navigator.connection; }
  catch (err) { conn = null; }
  if (!conn) return;
  function seed(reason) {
    if (state.tier || state.total) return;
    var tier = seedTier(conn.effectiveType);
    if (!tier) return;
    state.tier = tier;
    state.changedAt = now();
    var rec = {
      t: Math.round(now()),
      tier: tier,
      prev: null,
      bps: Math.round(state.bps),
      rtt: Math.round(state.rtt),
      reason: reason,
      samples: state.total
    };
    state.history.push(rec);
    publish(rec);
  }
  seed('connection-api');
  try {
    if (typeof conn.addEventListener === 'function') {
      conn.addEventListener('change', function () { seed('connection-api-change'); });
    }
  } catch (err) { /* no change events */ }
}

function wrapFetch(root, fail) {
  if (typeof root.fetch !== 'function' || root.fetch.__pong) return;
  var original = root.fetch;
  var wrapped = function () {
    var startedOnline = true;
    try { startedOnline = root.navigator.onLine !== false; }
    catch (err) { startedOnline = true; }
    var pending;
    try { pending = original.apply(this, arguments); }
    catch (err) {
      fail(startedOnline);
      throw err;
    }
    return Promise.resolve(pending).then(function (res) {
      return res;
    }, function (err) {
      fail(startedOnline);
      throw err;
    });
  };
  wrapped.__pong = true;
  try { root.fetch = wrapped; }
  catch (err) { /* fetch is sealed; samples still arrive via Resource Timing */ }
}

function wrapXHR(root, fail) {
  var XHR = root.XMLHttpRequest;
  if (!XHR || !XHR.prototype || XHR.prototype.__pongSend) return;
  var open = XHR.prototype.open;
  var send = XHR.prototype.send;
  var abort = XHR.prototype.abort;
  if (typeof open !== 'function' || typeof send !== 'function') return;
  try {
  XHR.prototype.open = function () {
    this.__pongTrack = true;
    return open.apply(this, arguments);
  };
  XHR.prototype.send = function () {
    var xhr = this;
    var startedOnline = true;
    try { startedOnline = root.navigator.onLine !== false; }
    catch (err) { startedOnline = true; }
    if (!xhr.__pongQueue) xhr.__pongQueue = [];
    var ticket = { abort: false, online: startedOnline, used: false };
    xhr.__pongQueue.push(ticket);
    if (xhr.__pongTrack && typeof xhr.addEventListener === 'function' && !xhr.__pongBound) {
      xhr.__pongBound = true;
      xhr.addEventListener('loadend', function () {
        var queue = xhr.__pongQueue || [];
        var current = queue.shift();
        if (!current || current.used) return;
        current.used = true;
        if (current.abort) return;
        var status = xhr.status;
        if (status === 0) fail(current.online);
      });
    }
    try {
      return send.apply(this, arguments);
    } catch (err) {
      if (xhr.__pongQueue[xhr.__pongQueue.length - 1] === ticket) xhr.__pongQueue.pop();
      throw err;
    }
  };
  if (typeof abort === 'function') {
    XHR.prototype.abort = function () {
      var queue = this.__pongQueue;
      if (queue && queue.length) queue[queue.length - 1].abort = true;
      return abort.apply(this, arguments);
    };
  }
  XHR.prototype.__pongSend = true;
  } catch (err) { /* prototype is sealed; Resource Timing still works */ }
}

export { DEFAULTS };
