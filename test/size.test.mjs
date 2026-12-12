import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { describe, it } from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const classic = readFileSync(join(root, 'pong.js'), 'utf8');
const esm = readFileSync(join(root, 'pong.mjs'), 'utf8');

describe('bundle', () => {
  it('stays under 5 kB gzipped and makes no network or storage calls of its own', () => {
    const gzip = gzipSync(Buffer.from(classic)).length;
    assert.ok(gzip < 5120, 'pong.js is ' + gzip + ' bytes gzipped');
    assert.ok(classic.length < 16000);
    for (const file of [classic, esm]) {
      assert.equal(file.includes('localStorage'), false);
      assert.equal(file.includes('sessionStorage'), false);
      assert.equal(file.includes('indexedDB'), false);
      assert.equal(file.includes('sendBeacon'), false);
      assert.equal(file.includes('http://'), false);
      assert.equal(file.includes('https://'), false);
    }
  });

  it('runs the classic build in a browser-like global and in an empty one', () => {
    const listeners = {};
    const sandbox = {
      document: {
        documentElement: { setAttribute() {}, getAttribute() { return null; } },
        readyState: 'complete',
        currentScript: null,
        addEventListener() {}
      },
      performance: { now() { return 10; }, getEntriesByType() { return []; } },
      navigator: { onLine: true },
      addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
      dispatchEvent() { return true; },
      CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; }
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    createContext(sandbox);
    runInContext(classic, sandbox);
    assert.equal(sandbox.Pong.tier, null);
    assert.equal(sandbox.Pong.support.connectionApi, false);
    assert.equal(typeof sandbox.Pong.on, 'function');

    const empty = {};
    empty.globalThis = empty;
    createContext(empty);
    assert.doesNotThrow(() => runInContext(classic, empty));
  });
});
