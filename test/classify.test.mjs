import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  absorb,
  createState,
  explainState,
  judge,
  lossRatio,
  median,
  normalizeConfig,
  noteFailure,
  noteOnline,
  pushSample,
  readSample,
  step
} from '../src/classify.mjs';

const cfg = normalizeConfig();

function feed(state, bps, ttfb, now) {
  pushSample(state, { bps: bps, ttfb: ttfb }, now, cfg);
  return step(state, now, true, cfg, 'timing');
}

describe('median and samples', () => {
  it('takes the middle of an odd list and the mean of an even list', () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, 1]), 2.5);
    assert.equal(median([]), 0);
  });

  it('measures bits per second and skips cache, tiny files, and unfinished entries', () => {
    const sample = readSample({
      transferSize: 24576,
      encodedBodySize: 24576,
      startTime: 0,
      responseStart: 40,
      responseEnd: 40 + 163.84
    }, cfg);
    assert.ok(Math.abs(sample.bps - 1200000) < 1);
    assert.equal(sample.ttfb, 40);

    assert.equal(readSample({
      transferSize: 0,
      encodedBodySize: 200000,
      startTime: 0,
      responseStart: 10,
      responseEnd: 20
    }, cfg), null);

    assert.equal(readSample({
      transferSize: 5000,
      encodedBodySize: 5000,
      startTime: 0,
      responseStart: 10,
      responseEnd: 30
    }, cfg), null);

    assert.equal(readSample({
      transferSize: 20000,
      encodedBodySize: 20000,
      startTime: 0,
      responseStart: 0,
      responseEnd: 30
    }, cfg), null);

    const slowSmall = readSample({
      transferSize: 4000,
      encodedBodySize: 4000,
      startTime: 0,
      responseStart: 20,
      responseEnd: 420
    }, cfg);
    assert.equal(slowSmall, null);
    assert.equal(judge({
      transferSize: 7999,
      encodedBodySize: 7999,
      startTime: 0,
      responseStart: 10,
      responseEnd: 5000
    }, cfg).skip, 'tiny');
    const atFloor = readSample({
      transferSize: 8000,
      encodedBodySize: 8000,
      decodedBodySize: 80000,
      startTime: 100,
      responseStart: 180,
      responseEnd: 900
    }, cfg);
    assert.equal(atFloor.bytes, 8000);
    assert.equal(atFloor.ttfb, 80);
    assert.equal(judge({
      transferSize: 0,
      encodedBodySize: 0,
      responseStart: 1,
      responseEnd: 2
    }, cfg).skip, 'opaque');
  });

  it('clamps one absurd sample to 50 Mbps', () => {
    const sample = readSample({
      transferSize: 24576,
      encodedBodySize: 24576,
      startTime: 0,
      responseStart: 10,
      responseEnd: 10.2
    }, cfg);
    assert.equal(sample.bps, 50000000);
  });
});

describe('tiers', () => {
  it('commits the first real sample immediately', () => {
    const state = createState();
    const rec = feed(state, 5000000, 40, 1000);
    assert.equal(state.tier, 'full');
    assert.equal(rec.reason, 'first');
  });

  it('classifies the measured thresholds', () => {
    const full = createState();
    feed(full, 1200000, 700, 1000);
    assert.equal(full.tier, 'full');

    const lean = createState();
    feed(lean, 600000, 2500, 1000);
    assert.equal(lean.tier, 'lean');

    const slow = createState();
    feed(slow, 400000, 400, 1000);
    assert.equal(slow.tier, 'minimal');

    const far = createState();
    feed(far, 5000000, 3000, 1000);
    assert.equal(far.tier, 'minimal');
  });

  it('does not let one fast sample promote a slow path', () => {
    const state = createState();
    feed(state, 750000, 100, 1000);
    feed(state, 750000, 100, 1100);
    feed(state, 750000, 100, 1200);
    assert.equal(state.tier, 'lean');
    feed(state, 88000000, 20, 2000);
    assert.equal(state.tier, 'lean');
    assert.ok(state.history.every((row) => row.tier !== 'full'));
  });

  it('moves up only after three agreeing reads and the dwell', () => {
    const state = createState();
    feed(state, 400000, 400, 1000);
    assert.equal(state.tier, 'minimal');
    feed(state, 5000000, 40, 1100);
    feed(state, 5000000, 40, 1200);
    feed(state, 5000000, 40, 1300);
    assert.equal(state.tier, 'minimal');
    feed(state, 5000000, 40, 1900);
    assert.equal(state.tier, 'full');
  });

  it('moves down on two slow reads without waiting', () => {
    const state = createState();
    feed(state, 5000000, 40, 1000);
    feed(state, 5000000, 40, 1100);
    feed(state, 5000000, 40, 1200);
    assert.equal(state.tier, 'full');
    feed(state, 400000, 400, 1300);
    assert.equal(state.tier, 'full');
    feed(state, 400000, 400, 1400);
    assert.equal(state.tier, 'minimal');
  });

  it('keeps a lossy fast path off full, and ignores failures that happened offline', () => {
    const state = createState();
    feed(state, 2000000, 80, 1000);
    feed(state, 2000000, 80, 1100);
    feed(state, 2000000, 80, 1200);
    assert.equal(state.tier, 'full');

    noteFailure(state, 2000, false);
    noteFailure(state, 2100, false);
    assert.equal(lossRatio(state, 2200, cfg), 0);
    step(state, 2200, true, cfg, 'timing');
    assert.equal(state.tier, 'full');
    step(state, 4000, true, cfg, 'timing');
    assert.equal(state.tier, 'full');

    noteOnline(state, 2500);
    noteFailure(state, 3000, true);
    step(state, 3000, true, cfg, 'timing');
    assert.equal(state.tier, 'full');
    step(state, 3100, true, cfg, 'timing');
    assert.equal(state.tier, 'lean');

    noteOnline(state, 4000);
    assert.equal(lossRatio(state, 4000, cfg), 0);
    feed(state, 2000000, 80, 5000);
    feed(state, 2000000, 80, 5100);
    feed(state, 2000000, 80, 5200);
    assert.equal(state.tier, 'full');
  });

  it('treats online as a hint and leaves the withhold tier on one new sample', () => {
    const state = createState();
    feed(state, 5000000, 40, 1000);
    assert.equal(state.tier, 'full');
    noteFailure(state, 2000, true);
    noteFailure(state, 2100, true);
    step(state, 3600, true, cfg, 'timing');
    assert.equal(state.tier, 'offline');
    assert.equal(state.history[state.history.length - 1].withheld, true);
    const hinted = step(state, 3700, true, cfg, 'online');
    assert.equal(hinted, null);
    assert.equal(state.tier, 'offline');
    feed(state, 5000000, 40, 3800);
    assert.equal(state.tier, 'full');
    assert.equal(state.history[state.history.length - 1].withheld, false);
  });

  it('does not treat the browser offline flag as a failed path', () => {
    const state = createState();
    const rec = step(state, 3000, false, cfg, 'offline');
    assert.equal(rec, null);
    assert.equal(state.tier, null);
  });

  it('keeps a fast pipe on full when the server is slow', () => {
    const state = createState();
    feed(state, 5000000, 900, 1000);
    feed(state, 5000000, 900, 2000);
    feed(state, 5000000, 900, 3000);
    assert.equal(state.tier, 'full');
    const report = explainState(state, cfg);
    assert.match(report.text, /diagnostic only/);
    assert.equal(report.rtt, 900);
  });

  it('adds overlapping transfers into one pipe sample', () => {
    const state = createState();
    const first = readSample({
      transferSize: 24576,
      encodedBodySize: 24576,
      startTime: 0,
      responseStart: 100,
      responseEnd: 600
    }, cfg);
    const second = readSample({
      transferSize: 24576,
      encodedBodySize: 24576,
      startTime: 0,
      responseStart: 100,
      responseEnd: 600
    }, cfg);
    absorb(state, first, 1000, cfg);
    absorb(state, second, 1000, cfg);
    step(state, 1000, true, cfg, 'timing');
    assert.equal(state.total, 2);
    assert.equal(state.recent.length, 1);
    assert.ok(state.bps > 700000);
    assert.equal(state.tier, 'lean');
  });

  it('says why the tier is still null', () => {
    const state = createState();
    state.ignored.cache = 2;
    state.ignored.opaque = 1;
    const report = explainState(state, cfg);
    assert.equal(report.tier, null);
    assert.match(report.text, /Ignored 2 cached, 1 cross-origin/);
  });

  it('treats two recent failures and a quiet gap as offline', () => {
    const state = createState();
    feed(state, 5000000, 40, 1000);
    noteFailure(state, 2000, true);
    noteFailure(state, 2200, true);
    const early = step(state, 2200, true, cfg, 'timing');
    assert.equal(early, null);
    const offline = step(state, 2500, true, cfg, 'timing');
    assert.equal(offline.tier, 'offline');
  });
});
