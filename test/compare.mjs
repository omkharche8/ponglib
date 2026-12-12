/**
 * Product-first comparison. Both pages request the 24 KB product before any
 * optional asset. The baseline then fetches the four heavy files from script.
 * The Pong page leaves those URLs on data-pong-src. Nothing is preloaded ahead
 * of the product. This file does not inject navigator.connection.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROFILES, start } from './server.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'test/results');
mkdirSync(outDir, { recursive: true });

const NAMES = ['fast', '3g', 'slow3g'];
const MODES = ['without', 'with'];
const TRIALS = 3;
const libraryBytes = readFileSync(join(root, 'pong.js')).length;

function median(values) {
  const nums = values.filter((value) => typeof value === 'number').slice().sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = nums.length >> 1;
  if (nums.length % 2) return nums[mid];
  return (nums[mid - 1] + nums[mid]) / 2;
}

function summarize(trials) {
  return {
    productMs: median(trials.map((row) => row.productMs)),
    buyMs: median(trials.map((row) => row.buyMs)),
    tierMs: median(trials.map((row) => row.tierMs)),
    bytes: median(trials.map((row) => row.bytes)),
    heavyBytes: median(trials.map((row) => row.heavyBytes)),
    tier: trials.map((row) => row.tier)
  };
}

async function runOne(browserType, profile, mode) {
  const server = await start({ profile: profile });
  const browser = await browserType.launch();
  const bodies = [];
  const pending = [];
  const started = [];
  let pongBytes = 0;
  try {
    const page = await browser.newPage();
    page.on('request', function (req) {
      try {
        const url = new URL(req.url());
        if (url.pathname !== '/blob') return;
        started.push(url.searchParams.get('name'));
      } catch (err) { /* ignore a bad url */ }
    });
    page.on('response', function (res) {
      const url = new URL(res.url());
      if (url.pathname === '/pong.js') {
        pending.push(res.body().then(function (buf) {
          pongBytes = buf.length;
        }, function () {}));
        return;
      }
      if (url.pathname !== '/blob') return;
      const name = url.searchParams.get('name');
      pending.push(res.body().then(function (buf) {
        bodies.push({ name: name, bytes: buf.length, status: res.status() });
      }, function () {}));
    });
    await page.goto(server.origin + '/compare?mode=' + mode, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForFunction(function () { return window.__done === true; }, null, { timeout: 22000 });
    await Promise.all(pending);
    const report = await page.evaluate(function () {
      return {
        productMs: window.__productMs == null ? null : window.__productMs,
        buyMs: window.__buyMs == null ? null : window.__buyMs,
        tierMs: window.__tierMs == null ? null : window.__tierMs,
        tier: window.__tier || null
      };
    });
    const sum = bodies.reduce(function (total, row) { return total + row.bytes; }, 0);
    const heavy = bodies.filter(function (row) { return row.name !== 'product'; })
      .reduce(function (total, row) { return total + row.bytes; }, 0);
    return {
      profile: profile,
      mode: mode,
      productMs: report.productMs,
      buyMs: report.buyMs,
      tierMs: report.tierMs,
      tier: report.tier,
      started: started,
      finished: bodies,
      bytes: sum,
      heavyBytes: heavy,
      pongBytes: pongBytes
    };
  } finally {
    await browser.close().catch(function () {});
    await server.close();
  }
}

async function readConnection(browserType) {
  const browser = await browserType.launch();
  try {
    const page = await browser.newPage();
    await page.goto('about:blank');
    return await page.evaluate(function () {
      var conn = navigator.connection;
      if (!conn) return { status: 'missing' };
      return {
        status: 'present',
        effectiveType: conn.effectiveType == null ? null : String(conn.effectiveType),
        downlink: typeof conn.downlink === 'number' ? conn.downlink : null,
        rtt: typeof conn.rtt === 'number' ? conn.rtt : null,
        saveData: typeof conn.saveData === 'boolean' ? conn.saveData : null,
        note: 'This is the browser API on this machine. It is not a reading of the shaped server path, and downlink is defined to be capped.'
      };
    });
  } finally {
    await browser.close().catch(function () {});
  }
}

function chart(summary) {
  const order = ['fast', '3g', 'slow3g'];
  const width = 880;
  const height = 460;
  let bars = '';
  order.forEach(function (name, index) {
    const row = summary.profiles[name];
    if (!row) return;
    const y = 78 + index * 120;
    const maxMs = Math.max(row.without.productMs || 0, row.with.productMs || 0, 1);
    function lane(dy, value, color, label) {
      const w = Math.max(2, Math.round((value / maxMs) * 280));
      return '<rect x="168" y="' + (y + dy) + '" width="' + w + '" height="22" fill="' + color + '"></rect>' +
        '<text x="' + (176 + w) + '" y="' + (y + dy + 16) + '" font-family="Georgia, serif" font-size="14" fill="#14221C">' + label + '</text>';
    }
    bars += '<text x="24" y="' + (y + 28) + '" font-family="Georgia, serif" font-size="16" fill="#14221C">' + name + '</text>';
    bars += lane(0, row.without.productMs, '#1F4B3A', row.without.productMs + ' ms');
    bars += lane(28, row.with.productMs, '#C4A46B', row.with.productMs + ' ms');
    bars += '<text x="560" y="' + (y + 18) + '" font-family="Georgia, serif" font-size="14" fill="#14221C">without ' + row.without.bytes + ' bytes</text>';
    bars += '<text x="560" y="' + (y + 42) + '" font-family="Georgia, serif" font-size="14" fill="#14221C">with ' + row.with.bytes + ' bytes</text>';
  });
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '">' +
    '<rect width="100%" height="100%" fill="#F6F1E7"></rect>' +
    '<text x="24" y="32" font-family="Georgia, serif" font-size="20" fill="#14221C">Time until the product body arrives. Shorter is better.</text>' +
    '<text x="24" y="52" font-family="Georgia, serif" font-size="14" fill="#5C564C">Dark bar: no Pong. Gold bar: with Pong. Byte totals exclude pong.js (' + summary.libraryBytes + ' bytes).</text>' +
    bars +
    '<text x="24" y="' + (height - 18) + '" font-family="Georgia, serif" font-size="13" fill="#5C564C">Median of ' + summary.trials + ' cold trials. ' + summary.browserVersion + '. Optional files start only after the product request.</text>' +
    '</svg>\n';
}

const { chromium } = await import('playwright');
const browser = await chromium.launch();
const browserVersion = browser.version();
await browser.close();

const connection = await readConnection(chromium);
const trials = [];
for (const profile of NAMES) {
  for (const mode of MODES) {
    for (let n = 1; n <= TRIALS; n++) {
      process.stdout.write(profile + ' ' + mode + ' ' + n + '\n');
      const row = await runOne(chromium, profile, mode);
      row.trial = n;
      trials.push(row);
      process.stdout.write(JSON.stringify({
        profile: row.profile,
        mode: row.mode,
        trial: n,
        productMs: row.productMs,
        buyMs: row.buyMs,
        tierMs: row.tierMs,
        tier: row.tier,
        bytes: row.bytes,
        heavyBytes: row.heavyBytes,
        started: row.started
      }) + '\n');
    }
  }
}

const profiles = {};
for (const name of NAMES) {
  const shape = PROFILES[name];
  const group = trials.filter((row) => row.profile === name);
  profiles[name] = {
    settings: { bps: shape.bps, latencyMs: shape.latency, loss: shape.loss },
    without: summarize(group.filter((row) => row.mode === 'without')),
    with: summarize(group.filter((row) => row.mode === 'with'))
  };
}

const summary = {
  engine: 'chromium',
  browserVersion: browserVersion,
  trials: TRIALS,
  ranAt: new Date().toISOString(),
  libraryBytes: libraryBytes,
  libraryNote: 'pong.js bytes are outside the asset totals. The with-Pong page loads that file from the head.',
  method: 'Both modes call fetch for the 24 KB product first. The baseline then fetches hero, reviews, recommendations, and film. The Pong page does not put those URLs in fetching attributes until the tier allows them. No optional preload runs before the product. navigator.connection is not injected.',
  connectionOnThisMachine: connection,
  profiles: profiles,
  trialsRaw: trials
};

writeFileSync(join(outDir, 'compare-chromium.json'), JSON.stringify(summary, null, 2));
writeFileSync(join(root, 'docs/pong-compare.svg'), chart(summary));
console.log('wrote test/results/compare-chromium.json and docs/pong-compare.svg');
