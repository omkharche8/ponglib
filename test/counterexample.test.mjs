import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attach } from '../src/runtime.mjs';
import { createState, explainState, normalizeConfig, pushSample, step } from '../src/classify.mjs';
import { benchPage } from './server.mjs';

const cfg = normalizeConfig();

function fakeRoot() {
  const listeners = {};
  let clock = 1000;
  const root = {
    document: {
      documentElement: {
        attrs: {},
        setAttribute(key, value) { this.attrs[key] = value; },
        getAttribute(key) { return this.attrs[key] || null; }
      },
      readyState: 'loading',
      currentScript: null,
      addEventListener() {},
      querySelectorAll() { return []; }
    },
    performance: { now() { return clock; }, getEntriesByType() { return []; } },
    navigator: { onLine: true },
    addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
    dispatchEvent() { return true; },
    emit(type) { (listeners[type] || []).forEach((fn) => fn({ type: type })); },
    setClock(value) { clock = value; },
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; }
  };
  root.fetch = function () { return Promise.resolve({ ok: true, status: 200 }); };
  function XHR() {}
  XHR.prototype.open = function () {};
  XHR.prototype.send = function () {};
  XHR.prototype.abort = function () {};
  XHR.prototype.addEventListener = function (type, fn) {
    (this._all || (this._all = [])).push({ type: type, fn: fn });
  };
  root.XMLHttpRequest = XHR;
  root.PerformanceObserver = function () { this.observe = function () {}; };
  return root;
}

function fastSample(ttfb) {
  const bytes = 24576;
  const bps = 5000000;
  const start = 1000;
  const first = ttfb == null ? 40 : ttfb;
  return {
    name: 'https://app.test/product',
    startTime: start,
    responseStart: start + first,
    responseEnd: start + first + (bytes * 8 / bps) * 1000,
    transferSize: bytes,
    encodedBodySize: bytes
  };
}

describe('counterexamples', () => {
  it('two HTTP 500s on a fast path leave the tier unchanged', async () => {
    const live = liveRoot();
    live.fetch = function () { return Promise.resolve({ ok: false, status: 500 }); };
    const api = attach(live);
    live.feed([fastSample(40), fastSample(40), fastSample(40)]);
    assert.equal(api.tier, 'full');
    await live.fetch('/a');
    await live.fetch('/b');
    assert.equal(api.tier, 'full');
    assert.equal(api.explain().withheld, false);
  });

  it('a 404 response does not change the tier and does not hold it off full', async () => {
    const root = liveRoot();
    root.fetch = function () { return Promise.resolve({ ok: false, status: 404 }); };
    const pong = attach(root);
    root.feed([fastSample(40)]);
    assert.equal(pong.tier, 'full');
    await root.fetch('/missing.jpg');
    root.setClock(5000);
    pong.configure({});
    assert.equal(pong.tier, 'full');
    assert.equal(pong.explain().loss, 0);
  });

  it('a 500 does not clear a loss state that was already there', async () => {
    const root = liveRoot();
    let status = 0;
    root.fetch = function () {
      if (status === 0) return Promise.reject(new Error('reset'));
      return Promise.resolve({ ok: false, status: 500 });
    };
    const pong = attach(root);
    root.feed([fastSample(40), fastSample(40), fastSample(40)]);
    await assert.rejects(() => root.fetch('/down'));
    const loss = pong.explain().loss;
    assert.ok(loss > 0);
    status = 500;
    await root.fetch('/missing');
    assert.equal(pong.explain().loss, loss);
  });

  it('two request rejections withhold optional assets and one does not', async () => {
    const root = liveRoot();
    root.fetch = function () { return Promise.reject(new Error('reset')); };
    const pong = attach(root);
    root.feed([fastSample(40)]);
    assert.equal(pong.tier, 'full');
    await assert.rejects(() => root.fetch('/a'));
    assert.equal(pong.tier, 'full');
    root.setClock(4000);
    await assert.rejects(() => root.fetch('/b'));
    assert.equal(pong.tier, 'offline');
    assert.equal(pong.explain().withheld, true);
  });

  it('one usable sample restores the tier after requests were failing', async () => {
    const root = liveRoot();
    root.fetch = function () { return Promise.reject(new Error('reset')); };
    const pong = attach(root);
    root.feed([fastSample(40)]);
    root.setClock(4000);
    await assert.rejects(() => root.fetch('/a'));
    await assert.rejects(() => root.fetch('/b'));
    assert.equal(pong.tier, 'offline');
    root.feed([fastSample(40)]);
    assert.equal(pong.tier, 'full');
    assert.equal(pong.explain().withheld, false);
  });

  it('a fast pipe with a 900 ms server stays full', () => {
    const state = createState();
    pushSample(state, { bps: 5000000, ttfb: 900 }, 1000, cfg);
    step(state, 1000, true, cfg, 'timing');
    pushSample(state, { bps: 5000000, ttfb: 900 }, 2000, cfg);
    step(state, 2000, true, cfg, 'timing');
    pushSample(state, { bps: 5000000, ttfb: 900 }, 3000, cfg);
    step(state, 3000, true, cfg, 'timing');
    assert.equal(state.tier, 'full');
    assert.equal(explainState(state, cfg).rtt, 900);
  });

  it('a genuinely slow path is minimal', () => {
    const state = createState();
    pushSample(state, { bps: 400000, ttfb: 400 }, 1000, cfg);
    step(state, 1000, true, cfg, 'timing');
    assert.equal(state.tier, 'minimal');
  });

  it('releases gated assets on load when every response is under 8 KB', () => {
    const img = node();
    const root = liveRoot();
    root.document.querySelectorAll = function () { return [img]; };
    const pong = attach(root);
    root.feed([tinyEntry()]);
    assert.equal(pong.tier, null);
    assert.equal(img.attrs.src, undefined);
    root.emit('load');
    assert.equal(img.attrs.src, '/hero.jpg');
    assert.equal(root.document.documentElement.getAttribute('data-pong'), null);
    const report = pong.explain();
    assert.equal(report.released, true);
    assert.match(report.text, /No reliable measurement\. Gated assets were released on load\./);
  });

  it('a usable sample arms gated assets before load', () => {
    const img = node();
    const root = liveRoot();
    root.document.querySelectorAll = function () { return [img]; };
    const pong = attach(root);
    root.feed([fastSample(40)]);
    assert.equal(pong.tier, 'full');
    assert.equal(img.attrs.src, '/hero.jpg');
    assert.equal(root.document.documentElement.getAttribute('data-pong'), 'full');
  });

  it('a cached revisit does not invent a slow tier', () => {
    const img = node();
    const root = liveRoot();
    root.document.querySelectorAll = function () { return [img]; };
    const pong = attach(root);
    root.feed([{
      name: 'https://app.test/hero.jpg',
      startTime: 1,
      responseStart: 2,
      responseEnd: 3,
      transferSize: 0,
      encodedBodySize: 180000
    }]);
    assert.equal(pong.tier, null);
    root.emit('load');
    assert.equal(img.attrs.src, '/hero.jpg');
    assert.equal(pong.explain().released, true);
  });

  it('does not gate the above-the-fold hero in the critical arm, and does gate it in the pong arm', () => {
    const gated = benchPage('pong', 0);
    const open = benchPage('pong-critical', 0);
    assert.match(gated, /id="hero"[^>]*data-pong-src=/);
    assert.doesNotMatch(gated, /id="hero"[^>]*\ssrc=/);
    assert.match(open, /id="hero"[^>]*src=/);
    assert.doesNotMatch(open, /id="hero"[^>]*data-pong-src=/);
  });

  it('a send that throws leaves no orphan ticket, and status 0 belongs to the next send', () => {
    const root = liveRoot();
    let boom = true;
    root.XMLHttpRequest.prototype.send = function () {
      if (boom) throw new Error('InvalidStateError');
    };
    root.XMLHttpRequest.prototype.addEventListener = function (type, fn) {
      (this._all || (this._all = [])).push({ type: type, fn: fn });
    };
    const pong = attach(root);
    root.feed([fastSample(40)]);
    const xhr = new root.XMLHttpRequest();
    xhr.open('GET', '/api');
    assert.throws(() => xhr.send(), /InvalidStateError/);
    boom = false;
    root.navigator.onLine = false;
    xhr.status = 0;
    xhr.send();
    (xhr._all || []).filter((row) => row.type === 'loadend').forEach((row) => row.fn());
    assert.equal(pong.explain().loss, 0);
    assert.equal(pong.tier, 'full');
  });
});

function node() {
  return {
    tagName: 'IMG',
    attrs: { 'data-pong-src': '/hero.jpg', 'data-pong-min': 'full' },
    getAttribute(name) { return this.attrs[name] || null; },
    setAttribute(name, value) { this.attrs[name] = value; }
  };
}

function tinyEntry() {
  return {
    name: 'https://app.test/small.js',
    startTime: 10,
    responseStart: 20,
    responseEnd: 80,
    transferSize: 4000,
    encodedBodySize: 4000
  };
}

function liveRoot() {
  const listeners = {};
  let clock = 1000;
  let observer = null;
  const root = {
    document: {
      documentElement: {
        attrs: {},
        setAttribute(key, value) { this.attrs[key] = value; },
        getAttribute(key) { return this.attrs[key] || null; }
      },
      readyState: 'loading',
      currentScript: null,
      addEventListener() {},
      querySelectorAll() { return []; }
    },
    performance: {
      now() { return clock; },
      getEntriesByType() { return []; }
    },
    navigator: { onLine: true },
    addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
    emit(type) { (listeners[type] || []).forEach((fn) => fn({ type: type })); },
    setClock(value) { clock = value; },
    dispatchEvent() { return true; },
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
    feed(entries) {
      if (observer) observer({ getEntries() { return entries; } });
    }
  };
  root.PerformanceObserver = function (fn) {
    observer = fn;
    this.observe = function () {};
  };
  root.fetch = function () { return Promise.resolve({ ok: true, status: 200 }); };
  function XHR() {}
  XHR.prototype.open = function () {};
  XHR.prototype.send = function () {};
  XHR.prototype.abort = function () {};
  XHR.prototype.addEventListener = function () {};
  root.XMLHttpRequest = XHR;
  return root;
}
