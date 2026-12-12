/**
 * Print the README table from test/results/bench-<engine>.json.
 * The numbers in the file are the only source. This script does not measure.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const engine = process.argv[2] || 'chromium';
const file = join(root, 'test/results/bench-' + engine + '.json');
const data = JSON.parse(readFileSync(file, 'utf8'));
const arms = ['eager', 'deferred', 'lazy', 'click', 'pong', 'pong-critical'];

function cell(stat) {
  if (!stat || stat.median == null) return '—';
  const med = Math.round(stat.median);
  const spread = stat.iqr == null ? '' : ' (IQR ' + Math.round(stat.iqr) + ')';
  return String(med) + spread;
}

let md = 'Engine ' + data.engine + ' ' + data.browserVersion + '. Trials ' + data.trials + '. Ran ' + data.ranAt + '.\n\n';
md += data.decision.headline + '\n\n';
md += '| Profile | Arm | Product ms | Buy delta ms | LCP ms | Bytes before product | Total bytes |\n';
md += '|---|---|---|---|---|---|---|\n';
for (const name of Object.keys(data.profiles)) {
  const group = data.profiles[name];
  for (const arm of arms) {
    const row = group.arms[arm];
    md += '| ' + name + ' | ' + arm + ' | ' + cell(row.productMs) + ' | ' + cell(row.buyDeltaMs) + ' | ' + cell(row.lcpMs) + ' | ' + cell(row.bytesBefore) + ' | ' + cell(row.bytes) + ' |\n';
  }
}
process.stdout.write(md);
