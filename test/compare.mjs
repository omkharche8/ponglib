/**
 * Same page, same shaped pipe, two copies.
 * without: hero, reviews, recommendations, and film are in the HTML.
 * with: those URLs sit on data-pong-src until the tier allows them.
 * The product payload is fetched in both. Bytes are the shaped bodies that finished.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from './server.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'test/results');
mkdirSync(outDir, { recursive: true });

const PROFILES = ['fast', '3g', 'slow3g'];
const MODES = ['without', 'with'];

function sum(rows) {
  return rows.reduce(function (total, row) { return total + row.bytes; }, 0);
}

async function runOne(browserType, profile, mode) {
  const server = await start({ profile: profile });
  const browser = await browserType.launch();
  const bodies = [];
  const pending = [];
  const started = [];
  try {
    const page = await browser.newPage();
    page.on('request', function (req) {
      try {
        const url = new URL(req.url());
        if (url.pathname !== '/blob') return;
        started.push(url.searchParams.get('name'));
      } catch (err) { /* ignore */ }
    });
    page.on('response', function (res) {
      const url = new URL(res.url());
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
      return { essentialMs: window.__essentialMs || null, tier: window.__tier || null };
    });
    return {
      engine: 'chromium',
      profile: profile,
      mode: mode,
      essentialMs: report.essentialMs,
      tier: report.tier,
      started: started,
      finished: bodies,
      bytes: sum(bodies),
      heavyBytes: sum(bodies.filter(function (item) { return item.name !== 'product'; }))
    };
  } finally {
    await browser.close().catch(function () {});
    await server.close();
  }
}

const { chromium } = await import('playwright');
const results = [];
for (const profile of PROFILES) {
  for (const mode of MODES) {
    process.stdout.write(profile + ' ' + mode + '\n');
    const row = await runOne(chromium, profile, mode);
    results.push(row);
    process.stdout.write(JSON.stringify({
      profile: row.profile,
      mode: row.mode,
      essentialMs: row.essentialMs,
      tier: row.tier,
      bytes: row.bytes,
      heavyBytes: row.heavyBytes,
      started: row.started
    }) + '\n');
  }
}

writeFileSync(join(outDir, 'compare-chromium.json'), JSON.stringify(results, null, 2));
console.log('wrote test/results/compare-chromium.json');
