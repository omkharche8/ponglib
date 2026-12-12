/**
 * Acceptance harness. Firefox runs first: it has no navigator.connection,
 * and that timing-only path is the one the library is for.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from './server.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const resultsDir = join(root, 'test/results');
mkdirSync(resultsDir, { recursive: true });

const CASES = [
  { profile: 'fast', expect: 'full', steady: true },
  { profile: '3g', expect: 'lean', steady: true },
  { profile: 'slow3g', expect: 'minimal', steady: true },
  { profile: 'flaky', expect: 'lean', never: 'full' },
  { profile: 'drop', expect: 'minimal', saw: 'full' },
  { profile: 'offline', server: 'fast', expect: 'offline', cut: 3000 },
  { profile: 'recovery', server: 'fast', expect: 'full', cut: 2500, restore: 6000 },
  { profile: 'parallel', server: '3g', expect: 'lean', steady: true, parallel: 4 }
];

const allowedPaths = new Set(['/test', '/pong.js', '/blob', '/favicon.ico']);

function settleOf(rows, expect) {
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].tier === expect) {
      const rest = rows.slice(i);
      const stayed = rest.every((row) => row.tier === expect);
      if (stayed) return { requests: rows[i].n, ms: rows[i].t, index: i };
    }
  }
  return null;
}

async function launchers() {
  const { chromium, firefox, webkit } = await import('playwright');
  const wanted = (process.env.PONG_ENGINE || 'firefox,chromium,webkit')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const all = [
    { name: 'firefox', type: firefox },
    { name: 'chromium', type: chromium },
    { name: 'chromium-no-connection', type: chromium, strip: true },
    { name: 'webkit', type: webkit }
  ];
  return all.filter((engine) => wanted.some((name) => engine.name === name || engine.name.startsWith(name)));
}

async function runCase(browserType, engine, spec) {
  const server = await start({ profile: spec.server || spec.profile });
  const browser = await browserType.launch();
  const context = await browser.newContext();
  const pageErrors = [];
  const requests = [];
  try {
    if (engine.strip) {
      await context.addInitScript(() => {
        const gone = { get() { return undefined; }, configurable: true };
        try { Object.defineProperty(Navigator.prototype, 'connection', gone); } catch (err) {}
        try { Object.defineProperty(navigator, 'connection', gone); } catch (err) {}
      });
    }
    if (engine.lie) {
      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'connection', {
          configurable: true,
          get() {
            return {
              effectiveType: '4g',
              downlink: 10,
              rtt: 50,
              saveData: false,
              addEventListener() {},
              removeEventListener() {}
            };
          }
        });
      });
    }
    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.on('request', (req) => {
      try { requests.push(new URL(req.url()).pathname); }
      catch (err) { requests.push(req.url()); }
    });
    const done = page.waitForFunction(() => window.__done === true, null, { timeout: 30000 });
    await page.goto(server.origin + '/test?ms=10000&parallel=' + (spec.parallel || 1), { waitUntil: 'domcontentloaded', timeout: 15000 });
    let cut = null;
    let restore = null;
    if (spec.cut) {
      await page.waitForTimeout(spec.cut);
      cut = await page.evaluate(() => performance.now());
      await context.setOffline(true);
      if (spec.restore) {
        await page.waitForTimeout(spec.restore - spec.cut);
        restore = await page.evaluate(() => performance.now());
        await context.setOffline(false);
      }
    }
    await done;
    const report = await page.evaluate(() => window.__report);
    const stray = requests.filter((path) => !allowedPaths.has(path));
    const history = report.history || [];
    const settle = settleOf(report.rows || [], spec.expect);
    const problems = [];
    if (pageErrors.length) problems.push('page error: ' + pageErrors[0]);
    if (stray.length) problems.push('unexpected request ' + stray[0]);
    if (report.tier !== spec.expect) problems.push('final ' + report.tier + ' expected ' + spec.expect);
    if (!report.support.resourceTiming) problems.push('resource timing unavailable');
    if (engine.name === 'firefox' && report.support.connectionApi) problems.push('firefox exposed connection API');
    if (engine.strip && report.support.connectionApi) problems.push('connection API still visible');
    if (spec.steady && settle && !(report.rows.slice(settle.index).every((row) => row.tier === spec.expect))) {
      problems.push('tier moved after settling');
    }
    if (spec.steady && !settle) problems.push('never settled on ' + spec.expect);
    if (spec.never && history.some((row) => row.tier === spec.never)) problems.push('reached ' + spec.never);
    if (spec.saw && !history.some((row) => row.tier === spec.saw)) problems.push('never saw ' + spec.saw);
    if (spec.cut && !spec.restore) {
      const off = history.find((row) => row.tier === 'offline');
      if (!off) problems.push('no offline record');
      else if (off.t - cut > 1500) problems.push('offline took ' + Math.round(off.t - cut) + ' ms');
    }
    if (spec.restore) {
      const after = (report.rows || []).filter((row) => row.t >= restore);
      const hit = after.findIndex((row) => row.tier === 'full');
      if (hit < 0 || hit >= 4) problems.push('recovery was not back to full within 4 responses');
    }
    const result = {
      engine: engine.name,
      profile: spec.profile,
      expected: spec.expect,
      final: report.tier,
      samples: report.samples,
      bps: Math.round(report.bps),
      rtt: Math.round(report.rtt),
      support: report.support,
      settle: settle ? { requests: settle.requests, ms: settle.ms } : null,
      tierChanges: history.length,
      history: history,
      rows: report.rows,
      libraryRequests: stray,
      passed: problems.length === 0,
      problems: problems,
      informational: !!spec.informational
    };
    writeFileSync(join(resultsDir, engine.name + '-' + spec.profile + '.json'), JSON.stringify(result, null, 2));
    const mark = result.passed ? 'ok' : 'FAIL';
    console.log(
      mark.padEnd(4),
      engine.name.padEnd(24),
      spec.profile.padEnd(10),
      String(report.tier).padEnd(8),
      settle ? (settle.requests + ' req / ' + settle.ms + ' ms') : 'no settle',
      problems[0] || ''
    );
    return result;
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
    await server.close();
  }
}

async function main() {
  let playwright;
  try {
    playwright = await import('playwright');
  } catch (err) {
    console.error('Install the dev dependency first: npm install');
    process.exit(1);
  }
  const engines = await launchers();
  const results = [];
  let webkitReason = '';
  for (const engine of engines) {
    try {
      const probe = await engine.type.launch();
      await probe.close();
    } catch (err) {
      webkitReason = String(err && err.message ? err.message : err).split('\n')[0];
      if (engine.name === 'webkit') {
        writeFileSync(join(resultsDir, 'webkit-skipped.json'), JSON.stringify({
          engine: 'webkit',
          skipped: true,
          reason: webkitReason
        }, null, 2));
        console.log('skip webkit  ' + webkitReason);
        continue;
      }
      console.error(engine.name + ' failed to launch: ' + webkitReason);
      process.exit(1);
    }
    for (const spec of CASES) {
      if (engine.name === 'chromium-no-connection' && (spec.cut || spec.profile === 'drop' || spec.profile === 'flaky')) {
        continue;
      }
      results.push(await runCase(engine.type, engine, spec));
    }
    if (engine.name === 'chromium') {
      results.push(await runCase(engine.type, { name: 'chromium-lie', type: engine.type, lie: true }, {
        profile: 'slow3g-lie',
        server: 'slow3g',
        expect: 'minimal',
        steady: true
      }));
    }
  }

  const required = results.filter((row) => !row.informational);
  const failed = required.filter((row) => !row.passed);
  console.log('');
  console.log(required.length - failed.length + '/' + required.length + ' acceptance runs passed');
  if (webkitReason && !results.some((row) => row.engine === 'webkit')) {
    console.log('WebKit was not measured. Safari support stays unverified.');
  }
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
