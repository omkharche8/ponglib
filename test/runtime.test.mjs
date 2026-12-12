import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attach } from '../src/runtime.mjs';
import { createPongStore } from '../src/react-store.mjs';

function fakeRoot(options) {
  const opts = options || {};
  const listeners = {};
  let clock = opts.clock == null ? 1000 : opts.clock;
  let observer = null;
  const root = {
    listeners: listeners,
    document: {
      documentElement: {
        attrs: {},
        setAttribute(key, value) { this.attrs[key] = value; },
        getAttribute(key) { return this.attrs[key] || null; }
      },
      readyState: 'loading',
      currentScript: opts.script || null,
      addEventListener(type, fn) {
        (listeners[type] || (listeners[type] = [])).push(fn);
      }
    },
    performance: {
      now() { return clock; },
      getEntriesByType() { return []; }
    },
    navigator: {
      onLine: opts.onLine !== false
    },
    PONG_CONFIG: opts.config || null,
    addEventListener(type, fn) {
      (listeners[type] || (listeners[type] = [])).push(fn);
    },
    dispatchEvent(ev) {
      (listeners[ev.type] || []).forEach((fn) => fn(ev));
      return true;
    },
    CustomEvent: function CustomEvent(type, init) {
      this.type = type;
      this.detail = init && init.detail;
    },
    setClock(value) { clock = value; },
    emit(type) {
      (listeners[type] || []).forEach((fn) => fn({ type: type, target: root }));
    }
  };
  if (opts.connection) root.navigator.connection = opts.connection;
  root.PerformanceObserver = function PerformanceObserver(fn) {
    observer = fn;
    this.observe = function () {};
  };
  root.feed = function (entries) {
    if (observer) observer({ getEntries: function () { return entries; } });
  };
  root.fetch = function () { return Promise.resolve({ ok: true }); };
  function XHR() {}
  XHR.prototype.open = function () {};
  XHR.prototype.send = function () {};
  XHR.prototype.abort = function () {};
  XHR.prototype.addEventListener = function (type, fn) {
    (this._ev || (this._ev = {}))[type] = fn;
  };
  root.XMLHttpRequest = XHR;
  return root;
}

function fire(xhr, type) {
  (xhr._all || []).filter((row) => row.type === type).forEach((row) => row.fn());
}

let seq = 0;
function sample(bps, ttfb) {
  seq += 1;
  const bytes = 24576;
  const seconds = (bytes * 8) / bps;
  const start = seq * 20000;
  return {
    name: 'https://app.test/asset-' + seq,
    startTime: start,
    responseStart: start + (ttfb == null ? 40 : ttfb),
    responseEnd: start + (ttfb == null ? 40 : ttfb) + seconds * 1000,
    transferSize: bytes,
    encodedBodySize: bytes
  };
}

describe('runtime', () => {
  it('stays inert without a document and never touches storage', () => {
    const bare = {};
    Object.defineProperty(bare, 'localStorage', { get() { throw new Error('storage'); } });
    const api = attach(bare);
    assert.equal(api.tier, null);
    assert.equal(api.bps, 0);
    assert.equal(typeof api.on(), 'function');
    assert.equal(attach(undefined).tier, null);
  });

  it('does not seed from a connection API that claims 4g on a slow path', () => {
    const root = fakeRoot({
      connection: {
        effectiveType: '4g',
        downlink: 10,
        rtt: 50,
        addEventListener() {}
      }
    });
    const pong = attach(root);
    assert.equal(pong.support.connectionApi, true);
    assert.equal(pong.config.seedFromConnectionApi, false);
    root.feed([sample(400000, 400), sample(400000, 400), sample(400000, 400)]);
    assert.equal(pong.tier, 'minimal');
    assert.ok(pong.history.every((row) => row.reason !== 'connection-api'));
    assert.equal(root.document.documentElement.getAttribute('data-pong'), 'minimal');
  });

  it('uses a connection seed only when asked, and lets later samples correct it', () => {
    const root = fakeRoot({
      config: { seedFromConnectionApi: true },
      connection: { effectiveType: '4g', downlink: 10, rtt: 20, addEventListener() {} }
    });
    const pong = attach(root);
    assert.equal(pong.tier, 'full');
    assert.equal(pong.history[0].reason, 'connection-api');
    root.feed([sample(400000, 400)]);
    assert.equal(pong.tier, 'full');
    root.feed([sample(400000, 400)]);
    assert.equal(pong.tier, 'minimal');
  });

  it('skips cached entries, tiny entries, and its own script', () => {
    const root = fakeRoot({
      script: { src: 'https://app.test/pong.js', getAttribute() { return null; } }
    });
    const pong = attach(root);
    root.feed([
      {
        name: 'https://app.test/pong.js',
        startTime: 1,
        responseStart: 2,
        responseEnd: 5,
        transferSize: 20000,
        encodedBodySize: 20000
      },
      {
        name: 'https://app.test/cached.jpg',
        startTime: 2,
        responseStart: 3,
        responseEnd: 4,
        transferSize: 0,
        encodedBodySize: 180000
      },
      sample(5000000, 30)
    ]);
    assert.equal(pong.sampleCount, 1);
    assert.equal(pong.tier, 'full');
  });

  it('counts one failure when one XHR is sent three times and one response is 500', () => {
    const root = fakeRoot();
    root.XMLHttpRequest.prototype.addEventListener = function (type, fn) {
      (this._all || (this._all = [])).push({ type: type, fn: fn });
    };
    const pong = attach(root);
    root.feed([sample(5000000, 30)]);
    assert.equal(pong.tier, 'full');
    root.setClock(3000);
    const xhr = new root.XMLHttpRequest();
    const appSaw = [];
    xhr.addEventListener('loadend', function () { appSaw.push(xhr.status); });
    xhr.open('GET', '/api');
    xhr.status = 200;
    xhr.send();
    xhr.send();
    xhr.status = 500;
    xhr.send();
    const ends = (xhr._all || []).filter((row) => row.type === 'loadend');
    assert.equal(ends.length, 2);
    ends.forEach((row) => row.fn());
    assert.deepEqual(appSaw, [500]);
    pong.configure({ offlineErrors: 1 });
    assert.equal(pong.tier, 'full');
  });

  it('does not count an aborted send, and counts the next send once', () => {
    const root = fakeRoot({ config: { offlineErrors: 1 } });
    root.XMLHttpRequest.prototype.addEventListener = function (type, fn) {
      (this._all || (this._all = [])).push({ type: type, fn: fn });
    };
    const pong = attach(root);
    root.feed([sample(5000000, 30)]);
    root.setClock(3000);
    const xhr = new root.XMLHttpRequest();
    xhr.open('GET', '/api');
    xhr.status = 0;
    xhr.send();
    xhr.abort();
    fire(xhr, 'loadend');
    assert.equal(pong.tier, 'full');
    xhr.status = 0;
    xhr.send();
    fire(xhr, 'loadend');
    assert.equal(pong.tier, 'offline');
    assert.equal(pong.history.filter((row) => row.tier === 'offline').length, 1);
  });

  it('counts a failed fetch without swallowing the rejection', async () => {
    const root = fakeRoot();
    root.fetch = function () { return Promise.reject(new Error('down')); };
    const pong = attach(root);
    root.feed([sample(5000000, 30), sample(5000000, 30)]);
    assert.equal(pong.tier, 'full');
    await assert.rejects(() => root.fetch('/api'), /down/);
    await assert.rejects(() => root.fetch('/api'), /down/);
    root.setClock(4000);
    root.feed([sample(5000000, 30)]);
    assert.equal(pong.tier, 'lean');
  });

  it('does not withhold because the browser says offline, and one sample restores a real withhold', async () => {
    const root = fakeRoot();
    root.fetch = function () { return Promise.reject(new Error('down')); };
    const seen = [];
    const pong = attach(root);
    const off = pong.on((row) => seen.push(row));
    root.feed([sample(5000000, 30)]);
    assert.equal(pong.tier, 'full');
    root.navigator.onLine = false;
    root.emit('offline');
    assert.equal(pong.tier, 'full');
    assert.equal(root.document.documentElement.getAttribute('data-pong'), 'full');
    root.navigator.onLine = true;
    root.setClock(4000);
    await assert.rejects(() => root.fetch('/api'), /down/);
    await assert.rejects(() => root.fetch('/api'), /down/);
    assert.equal(pong.tier, 'offline');
    assert.equal(pong.explain().withheld, true);
    root.emit('online');
    assert.equal(pong.tier, 'offline');
    root.feed([sample(5000000, 30)]);
    assert.equal(pong.tier, 'full');
    assert.equal(seen[0].tier, 'full');
    off();
    assert.equal(pong.support.resourceTiming, true);
    assert.equal(pong.support.onLine, true);
  });

  it('reads a data-config override from the script tag', () => {
    const root = fakeRoot({
      script: {
        src: '',
        getAttribute(name) {
          return name === 'data-config' ? '{"fullBps":100000,"leanBps":50000}' : null;
        }
      }
    });
    const pong = attach(root);
    root.feed([sample(80000, 40)]);
    assert.equal(pong.tier, 'lean');
    assert.equal(pong.config.fullBps, 100000);
  });

  it('starts a marked image when the tier allows it and does not start it twice', () => {
    const img = {
      tagName: 'IMG',
      attrs: { 'data-pong-src': '/hero.jpg', 'data-pong-min': 'lean' },
      getAttribute(name) { return this.attrs[name] || null; },
      setAttribute(name, value) { this.attrs[name] = value; }
    };
    const root = fakeRoot();
    root.document.querySelectorAll = function () { return [img]; };
    const pong = attach(root);
    assert.equal(img.attrs.src, undefined);
    root.feed([sample(400000, 400)]);
    assert.equal(pong.tier, 'minimal');
    assert.equal(img.attrs.src, undefined);
    root.feed([sample(5000000, 30)]);
    root.feed([sample(5000000, 30)]);
    root.setClock(5000);
    root.feed([sample(5000000, 30)]);
    assert.equal(pong.tier, 'full');
    assert.equal(img.attrs.src, '/hero.jpg');
    assert.equal(img.attrs['data-pong-armed'], '1');
  });

  it('copies srcset and sizes when the tier allows them, and uses srcset for a picture source', () => {
    function node(tag, attrs, parent) {
      return {
        tagName: tag,
        parentNode: parent || null,
        attrs: attrs,
        getAttribute(name) { return this.attrs[name] || null; },
        setAttribute(name, value) { this.attrs[name] = value; }
      };
    }
    const picture = { tagName: 'PICTURE' };
    const img = node('IMG', {
      'data-pong-src': '/hero.jpg',
      'data-pong-srcset': '/hero.jpg 800w, /hero-large.jpg 1600w',
      'data-pong-sizes': '100vw',
      'data-pong-min': 'lean'
    });
    const source = node('SOURCE', {
      'data-pong-src': '/hero.webp',
      'data-pong-min': 'full'
    }, picture);
    const root = fakeRoot();
    root.document.querySelectorAll = function () { return [img, source]; };
    const pong = attach(root);
    root.feed([sample(400000, 400)]);
    assert.equal(pong.tier, 'minimal');
    assert.equal(img.attrs.src, undefined);
    assert.equal(img.attrs.srcset, undefined);
    assert.equal(img.attrs.sizes, undefined);
    root.feed([sample(900000, 80)]);
    root.feed([sample(900000, 80)]);
    root.setClock(5000);
    root.feed([sample(900000, 80)]);
    assert.equal(pong.tier, 'lean');
    assert.equal(img.attrs.src, '/hero.jpg');
    assert.equal(img.attrs.srcset, '/hero.jpg 800w, /hero-large.jpg 1600w');
    assert.equal(img.attrs.sizes, '100vw');
    assert.equal(source.attrs.srcset, undefined);
    assert.equal(source.attrs.src, undefined);
    root.setClock(9000);
    root.feed([sample(5000000, 30)]);
    root.feed([sample(5000000, 30)]);
    root.feed([sample(5000000, 30)]);
    root.feed([sample(5000000, 30)]);
    root.feed([sample(5000000, 30)]);
    assert.equal(pong.tier, 'full');
    assert.equal(source.attrs.srcset, '/hero.webp');
    assert.equal(source.attrs.src, undefined);
  });

  it('explains which responses were ignored', () => {
    const root = fakeRoot();
    const pong = attach(root);
    root.feed([
      {
        name: 'https://cdn.test/a.jpg',
        startTime: 1,
        responseStart: 2,
        responseEnd: 3,
        transferSize: 0,
        encodedBodySize: 0
      },
      {
        name: 'https://app.test/tiny.js',
        startTime: 10,
        responseStart: 11,
        responseEnd: 20,
        transferSize: 2000,
        encodedBodySize: 2000
      }
    ]);
    const report = pong.explain();
    assert.equal(report.tier, null);
    assert.equal(report.ignored.opaque, 1);
    assert.equal(report.ignored.tiny, 1);
    assert.match(report.text, /No usable sample/);
  });

  it('rechecks the last modest URL once while a poor tier stays quiet', () => {
    let timer = null;
    let scheduled = 0;
    const calls = [];
    const root = fakeRoot({ config: { recheck: true, recheckAfter: 1000 } });
    root.setTimeout = function (fn, ms) {
      scheduled += 1;
      timer = { fn: fn, ms: ms };
      return scheduled;
    };
    root.clearTimeout = function () { timer = null; };
    root.fetch = function (url) {
      calls.push(url);
      return Promise.resolve({
        ok: true,
        arrayBuffer: function () { return Promise.resolve(new ArrayBuffer(8)); }
      });
    };
    const pong = attach(root);
    root.feed([sample(400000, 400)]);
    assert.equal(pong.tier, 'minimal');
    assert.equal(timer.ms, 1000);
    const armed = scheduled;
    timer.fn();
    assert.equal(calls.length, 1);
    assert.equal(typeof calls[0], 'string');
    root.feed([sample(400000, 400)]);
    assert.equal(calls.length, 1);
    assert.equal(scheduled, armed);
  });

  it('leaves the withhold tier on one new sample and does not fetch to get there', async () => {
    let fetches = 0;
    const root = fakeRoot();
    root.fetch = function () {
      fetches += 1;
      return Promise.reject(new Error('down'));
    };
    const pong = attach(root);
    root.feed([sample(5000000, 30)]);
    assert.equal(pong.tier, 'full');
    root.setClock(4000);
    await assert.rejects(() => root.fetch('/api'), /down/);
    await assert.rejects(() => root.fetch('/api'), /down/);
    assert.equal(pong.tier, 'offline');
    const before = fetches;
    root.emit('online');
    assert.equal(pong.tier, 'offline');
    root.fetch = function () { fetches += 1; return Promise.resolve({ ok: true }); };
    root.feed([sample(5000000, 30)]);
    assert.equal(pong.tier, 'full');
    assert.equal(fetches, before);
  });

  it('stays offline when the recovery check keeps failing, and clears it when recheck stops', async () => {
    let timer = null;
    const calls = [];
    const root = fakeRoot({ config: { recheck: true, recheckAfter: 1000 } });
    root.location = { origin: 'https://app.test', href: 'https://app.test/shop' };
    root.URL = URL;
    root.setTimeout = function (fn, ms) {
      timer = { fn: fn, ms: ms };
      return 1;
    };
    root.clearTimeout = function () { timer = null; };
    root.fetch = function (url) {
      calls.push(url);
      return Promise.reject(new Error('still down'));
    };
    const pong = attach(root);
    root.feed([sample(400000, 400)]);
    assert.equal(pong.tier, 'minimal');
    root.setClock(4000);
    await assert.rejects(() => root.fetch('/api'), /still down/);
    await assert.rejects(() => root.fetch('/api'), /still down/);
    assert.equal(pong.tier, 'offline');
    assert.ok(timer);
    const before = calls.length;
    timer.fn();
    assert.equal(calls.length, before + 1);
    assert.equal(String(calls[calls.length - 1]).indexOf('https://app.test/'), 0);
    return new Promise(function (resolve) { setTimeout(resolve, 0); }).then(function () {
      assert.equal(pong.tier, 'offline');
      assert.equal(timer.ms, 2000);
      pong.configure({ recheck: false });
      assert.equal(timer, null);
    });
  });

  it('does not arm a node whose placement throws, then arms it once on retry', () => {
    let failSrc = true;
    let srcSets = 0;
    const img = {
      tagName: 'IMG',
      attrs: { 'data-pong-src': '/hero.jpg', 'data-pong-min': 'minimal' },
      getAttribute(name) { return this.attrs[name] || null; },
      setAttribute(name, value) {
        if (name === 'src' && failSrc) {
          failSrc = false;
          throw new Error('not yet');
        }
        if (name === 'src') srcSets += 1;
        this.attrs[name] = value;
      }
    };
    const root = fakeRoot();
    root.document.querySelectorAll = function () { return [img]; };
    const pong = attach(root);
    root.feed([sample(400000, 400)]);
    assert.equal(pong.tier, 'minimal');
    assert.equal(img.attrs.src, undefined);
    assert.equal(img.attrs['data-pong-armed'], undefined);
    pong.configure({});
    assert.equal(img.attrs.src, '/hero.jpg');
    assert.equal(img.attrs['data-pong-armed'], '1');
    assert.equal(srcSets, 1);
    pong.configure({});
    assert.equal(srcSets, 1);
  });

  it('counts a repeated buffered entry once inside a long batch', () => {
    const root = fakeRoot();
    const pong = attach(root);
    const entries = [];
    for (let i = 0; i < 401; i++) {
      entries.push({
        name: 'https://app.test/file-' + i,
        startTime: 1000 + i,
        responseStart: 1040 + i,
        responseEnd: 1300 + i,
        transferSize: 20000,
        encodedBodySize: 20000
      });
    }
    entries.push({
      name: entries[0].name,
      startTime: entries[0].startTime,
      responseStart: entries[0].responseStart,
      responseEnd: entries[0].responseEnd,
      transferSize: 20000,
      encodedBodySize: 20000
    });
    root.feed(entries);
    assert.equal(pong.sampleCount, 401);
  });

  it('arms added nodes from the mutation record, not the whole document', () => {
    let documentScans = 0;
    const img = {
      tagName: 'IMG',
      attrs: { 'data-pong-src': '/late.jpg', 'data-pong-min': 'minimal' },
      getAttribute(name) { return this.attrs[name] || null; },
      setAttribute(name, value) { this.attrs[name] = value; },
      querySelectorAll() { return []; }
    };
    const root = fakeRoot();
    root.document.querySelectorAll = function () {
      documentScans += 1;
      return [];
    };
    let observe = null;
    root.MutationObserver = function (fn) {
      observe = fn;
      this.observe = function () {};
    };
    const pong = attach(root);
    root.feed([sample(400000, 400)]);
    assert.equal(pong.tier, 'minimal');
    const scansBefore = documentScans;
    observe([{ addedNodes: [img] }]);
    assert.equal(documentScans, scansBefore);
    assert.equal(img.attrs.src, '/late.jpg');
    assert.equal(img.attrs['data-pong-armed'], '1');
  });

  it('tells a React subscriber when the bit rate changes and the tier stays put', () => {
    const root = fakeRoot();
    const pong = attach(root);
    const store = createPongStore(pong);
    root.feed([sample(700000, 80)]);
    assert.equal(pong.tier, 'lean');
    const first = store.getSnapshot();
    let notices = 0;
    store.subscribe(function () { notices += 1; });
    root.feed([sample(900000, 80)]);
    assert.equal(pong.tier, 'lean');
    assert.equal(notices, 1);
    assert.notEqual(store.getSnapshot(), first);
    assert.equal(store.getSnapshot().tier, 'lean');
    assert.ok(store.getSnapshot().bps > first.bps);
  });
});
