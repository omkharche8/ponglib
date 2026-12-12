import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attach } from '../src/runtime.mjs';

function rootWith(fetchImpl) {
  const listeners = {};
  let observer = null;
  const root = {
    document: {
      documentElement: {
        setAttribute() {},
        getAttribute() { return null; }
      },
      readyState: 'loading',
      currentScript: null,
      addEventListener() {},
      querySelectorAll() { return []; }
    },
    performance: { now() { return 1000; }, getEntriesByType() { return []; } },
    navigator: { onLine: true },
    addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
    dispatchEvent() { return true; },
    CustomEvent: function CustomEvent() {},
    fetch: fetchImpl
  };
  function XHR() {}
  XHR.prototype.open = function () {};
  XHR.prototype.send = function () {};
  XHR.prototype.abort = function () {};
  XHR.prototype.addEventListener = function () {};
  root.XMLHttpRequest = XHR;
  root.PerformanceObserver = function (fn) {
    observer = fn;
    this.observe = function () {};
  };
  root.MutationObserver = function (fn) {
    root._mutate = fn;
    this.observe = function () {};
  };
  void observer;
  return root;
}

describe('overhead', () => {
  it('prints the cost of wrapped fetch and one mutation batch', () => {
    const root = rootWith(function () { return Promise.resolve({ ok: true, status: 200 }); });
    attach(root);
    const start = process.hrtime.bigint();
    for (let i = 0; i < 1000; i++) root.fetch('/x');
    const fetchMs = Number(process.hrtime.bigint() - start) / 1e6;
    const nodes = [];
    for (let i = 0; i < 500; i++) {
      nodes.push({
        getAttribute() { return null; },
        querySelectorAll() { return []; }
      });
    }
    const batch = process.hrtime.bigint();
    root._mutate([{ addedNodes: nodes }]);
    const mutateMs = Number(process.hrtime.bigint() - batch) / 1e6;
    console.log('overhead fetch1000_ms=' + fetchMs.toFixed(3) + ' mutate500_ms=' + mutateMs.toFixed(3));
    assert.ok(fetchMs < 2, '1000 wrapped fetches took ' + fetchMs + ' ms');
    assert.ok(mutateMs < 1, '500-node mutation took ' + mutateMs + ' ms');
  });
});
