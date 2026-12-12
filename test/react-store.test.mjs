import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPongStore } from '../src/react-store.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function fakePong(initial) {
  const listeners = [];
  const pong = {
    tier: initial.tier,
    bps: initial.bps,
    rtt: initial.rtt,
    on(fn) {
      listeners.push(fn);
      return function () {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    emit() {
      listeners.slice().forEach((fn) => fn());
    }
  };
  return pong;
}

describe('usePong store', () => {
  it('serves an empty snapshot from the server and again while the tier is null', () => {
    const pong = fakePong({ tier: null, bps: 0, rtt: 0 });
    const store = createPongStore(pong);
    const server = store.getServerSnapshot();
    assert.deepEqual(server, { tier: null, bps: 0, rtt: 0 });
    assert.equal(store.getSnapshot(), server);
    assert.equal(store.getServerSnapshot(), server);
  });

  it('keeps the same client object until the reading changes', () => {
    const pong = fakePong({ tier: 'lean', bps: 700000, rtt: 80 });
    const store = createPongStore(pong);
    const first = store.getSnapshot();
    assert.equal(store.getSnapshot(), first);
    assert.equal(store.getServerSnapshot().tier, null);
    pong.tier = 'full';
    pong.bps = 2000000;
    const next = store.getSnapshot();
    assert.notEqual(next, first);
    assert.equal(next.tier, 'full');
    assert.equal(store.getSnapshot(), next);
  });

  it('subscribes through Pong.on and can unsubscribe', () => {
    const pong = fakePong({ tier: null, bps: 0, rtt: 0 });
    const store = createPongStore(pong);
    let calls = 0;
    const off = store.subscribe(() => { calls += 1; });
    pong.emit();
    assert.equal(calls, 1);
    off();
    pong.emit();
    assert.equal(calls, 1);
  });

  it('wires usePong to the server snapshot', () => {
    const source = readFileSync(join(root, 'react.mjs'), 'utf8');
    assert.match(source, /useSyncExternalStore\(store\.subscribe, store\.getSnapshot, store\.getServerSnapshot\)/);
    assert.match(source, /from '\.\/pong\.mjs'/);
  });
});
