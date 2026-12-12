import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { minify } from 'terser';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function strip(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/^\s*import[\s\S]*?from\s+['"][^'"]+['"];?/gm, '')
    .replace(/^\s*export\s+(?=function|const|var|class|let)/gm, '')
    .replace(/^\s*export\s*\{[^}]*\};?\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const classify = strip(readFileSync(join(root, 'src/classify.mjs'), 'utf8'));
const runtime = strip(readFileSync(join(root, 'src/runtime.mjs'), 'utf8'));

const banner = '';

const body = `${classify}\n\n${runtime}\n`;

const classic = `${banner}(function (root) {
  'use strict';
${body}
  var api = attach(root);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
`;

const esm = `${banner}${body}
var Pong = attach(typeof globalThis !== 'undefined' ? globalThis : this);
export default Pong;
export { Pong };
`;

const options = {
  compress: { passes: 3, ecma: 2017, unsafe: true },
  mangle: { safari10: true },
  ecma: 2017,
  format: { comments: /^!/, ecma: 2017 }
};
const classicMin = await minify(classic, options);
const esmMin = await minify(esm, Object.assign({ module: true }, options));
if (!classicMin.code || !esmMin.code) throw new Error('minify failed');
writeFileSync(join(root, 'pong.js'), classicMin.code);
writeFileSync(join(root, 'pong.mjs'), esmMin.code);
console.log('built pong.js (' + classicMin.code.length + ' bytes) and pong.mjs');
