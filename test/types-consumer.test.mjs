import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(root, 'node_modules/typescript/bin/tsc');

describe('types', () => {
  it('typechecks a consumer import of ponglib and ponglib/react', () => {
    assert.equal(existsSync(tsc), true, 'typescript is installed');
    const result = spawnSync(process.execPath, [tsc, '--project', join(root, 'test/consumer/tsconfig.json')], {
      cwd: root,
      encoding: 'utf8'
    });
    assert.equal(result.status, 0, (result.stdout || '') + (result.stderr || ''));
  });
});
