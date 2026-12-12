import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'results');

function load() {
  let names = [];
  try { names = readdirSync(dir).filter((name) => name.endsWith('.json')); }
  catch (err) { return []; }
  return names.map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')));
}

const rows = load().filter((row) => !row.skipped && !row.informational);
if (!rows.length) {
  console.log('No results in test/results yet.');
  process.exit(0);
}

const header = ['Engine', 'Profile', 'Final', 'Expected', 'Settle', 'Tier changes', 'Pass'];
const table = [header, ...rows.sort((a, b) => (a.engine + a.profile).localeCompare(b.engine + b.profile)).map((row) => [
  row.engine,
  row.profile,
  row.final || '—',
  row.expected || '—',
  row.settle ? (row.settle.requests + ' req / ' + row.settle.ms + ' ms') : '—',
  String(row.tierChanges == null ? '—' : row.tierChanges),
  row.passed ? 'yes' : 'no'
])];

const widths = header.map((_, index) => Math.max(...table.map((line) => String(line[index]).length)));
for (const line of table) {
  console.log(line.map((cell, index) => String(cell).padEnd(widths[index])).join('  '));
}
