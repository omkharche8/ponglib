/**
 * Five arms on one server and one byte size per profile.
 * eager, deferred, lazy, and click do not load pong.js.
 * pong gates every optional element. pong-critical leaves the hero ungated.
 * This file does not inject navigator.connection and does not change thresholds.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROFILES, start } from './server.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'test/results');
mkdirSync(outDir, { recursive: true });

const PROFILES_RUN = ['fast', '3g', 'slow3g', 'serverSlow', 'lossy', 'cached', 'tiny'];
const ARMS = ['eager', 'deferred', 'lazy', 'click', 'pong', 'pong-critical'];
const TRIALS = 5;
const libraryBytes = readFileSync(join(root, 'pong.js')).length;

function median(values) {
  const nums = values.filter((value) => typeof value === 'number').slice().sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = nums.length >> 1;
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

function iqr(values) {
  const nums = values.filter((value) => typeof value === 'number').slice().sort((a, b) => a - b);
  if (nums.length < 2) return null;
  const at = function (p) {
    const index = (nums.length - 1) * p;
    const low = Math.floor(index);
    const high = Math.ceil(index);
    if (low === high) return nums[low];
    return nums[low] + (nums[high] - nums[low]) * (index - low);
  };
  return at(0.75) - at(0.25);
}

function summarize(rows, key) {
  const values = rows.map((row) => row[key]);
  return { median: median(values), iqr: iqr(values) };
}

async function runOne(browserType, profile, arm, trial) {
  const server = await start({ profile: profile });
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const bytes = profile === 'tiny' ? 4096 : 0;
    const url = server.origin + '/bench?arm=' + arm + (bytes ? '&bytes=' + bytes : '');
    if (profile === 'cached') {
      await page.goto(url, { waitUntil: 'load', timeout: 30000 });
      await page.waitForFunction(function () { return window.__done === true; }, null, { timeout: 30000 });
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    } else {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    }
    if (arm === 'click') {
      await page.waitForFunction(function () { return window.__productMs != null; }, null, { timeout: 30000 });
      await page.click('#more');
      await page.click('#play');
    }
    await page.waitForFunction(function () { return window.__done === true; }, null, { timeout: 30000 });
    const report = await page.evaluate(function () {
      return {
        productMs: window.__productMs == null ? null : window.__productMs,
        buyMs: window.__buyMs == null ? null : window.__buyMs,
        lcpMs: window.__lcpMs == null ? null : window.__lcpMs,
        bytesBefore: window.__bytesBefore == null ? null : window.__bytesBefore,
        bytes: window.__bytes == null ? null : window.__bytes,
        requests: window.__requests == null ? null : window.__requests,
        tier: window.__tier || null,
        tierMs: window.__tierMs == null ? null : window.__tierMs,
        tierBeforeProduct: window.__tierBefore === true
      };
    });
    report.profile = profile;
    report.arm = arm;
    report.trial = trial;
    report.buyDeltaMs = (typeof report.buyMs === 'number' && typeof report.productMs === 'number')
      ? report.buyMs - report.productMs
      : null;
    return report;
  } finally {
    await browser.close();
    await server.close();
  }
}

function decide(profiles) {
  const notes = [];
  let within = true;
  for (const name of PROFILES_RUN) {
    const group = profiles[name].arms;
    const others = ['eager', 'deferred', 'lazy', 'click'].map((arm) => group[arm].productMs.median).filter((value) => typeof value === 'number');
    const best = others.length ? Math.min.apply(null, others) : null;
    const pong = group.pong.productMs.median;
    const close = best != null && typeof pong === 'number' && pong <= best * 1.1;
    if (!close) within = false;
    notes.push({ profile: name, bestProductMs: best, pongProductMs: pong, within10: close });
  }
  return {
    pongWithin10PercentOfBestProduct: within,
    headline: within
      ? 'Deferral is the product-time story. Lead with bytes and data saved.'
      : 'Pong is slower than the best non-Pong arm on product time for at least one profile. Do not claim a product-time win.',
    profiles: notes
  };
}

const { chromium } = await import('playwright');
const launched = await chromium.launch();
const browserVersion = launched.version();
await launched.close();

const trials = [];
for (const profile of PROFILES_RUN) {
  for (const arm of ARMS) {
    for (let n = 1; n <= TRIALS; n++) {
      process.stdout.write(profile + ' ' + arm + ' ' + n + '\n');
      const row = await runOne(chromium, profile, arm, n);
      trials.push(row);
      process.stdout.write(JSON.stringify(row) + '\n');
    }
  }
}

const profiles = {};
for (const name of PROFILES_RUN) {
  const shape = PROFILES[name];
  const group = trials.filter((row) => row.profile === name);
  const arms = {};
  for (const arm of ARMS) {
    const rows = group.filter((row) => row.arm === arm);
    arms[arm] = {
      productMs: summarize(rows, 'productMs'),
      buyMs: summarize(rows, 'buyMs'),
      buyDeltaMs: summarize(rows, 'buyDeltaMs'),
      lcpMs: summarize(rows, 'lcpMs'),
      bytesBefore: summarize(rows, 'bytesBefore'),
      bytes: summarize(rows, 'bytes'),
      requests: summarize(rows, 'requests'),
      tierMs: summarize(rows, 'tierMs'),
      tiers: rows.map((row) => row.tier),
      tierBeforeProduct: rows.map((row) => row.tierBeforeProduct)
    };
  }
  profiles[name] = {
    settings: {
      bps: shape.bps,
      latencyMs: shape.latency,
      thinkMs: shape.think || 0,
      loss: shape.loss,
      reset: !!shape.reset
    },
    arms: arms
  };
}

const decision = decide(profiles);
const summary = {
  engine: 'chromium',
  browserVersion: browserVersion,
  trials: TRIALS,
  ranAt: new Date().toISOString(),
  libraryBytes: libraryBytes,
  method: 'Same page, same server, same byte sizes. eager sets optional image and video URLs in the same turn as the product fetch. deferred waits for the product body. lazy uses loading=lazy and a video with preload=none. click waits for Load reviews and Play film. pong gates every optional element. pong-critical leaves the hero in the HTML. buyReady is stamped in the same callback as productReady, immediately after it. The per-trial delta is buyDeltaMs. Thresholds are the defaults.',
  decision: decision,
  profiles: profiles,
  trialsRaw: trials
};

writeFileSync(join(outDir, 'bench-chromium.json'), JSON.stringify(summary, null, 2));
console.log('wrote test/results/bench-chromium.json');
console.log(decision.headline);
console.log(JSON.stringify(decision.profiles, null, 2));
