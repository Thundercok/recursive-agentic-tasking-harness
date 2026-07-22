import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from './env.ts';

const isCheckout = fs.existsSync(path.join(ROOT_DIR, '.git'));

// .rat_diet_stats.json was missing from .gitignore: after using the Web Desk it showed up in
// `git status` and could be committed with the user's token-diet history.
test('every Web Desk state file in the checkout is git-ignored', { skip: !isCheckout && 'not a git checkout' }, () => {
  const names = new Set<string>();
  for (const f of fs.readdirSync(path.join(ROOT_DIR, 'server'))) {
    if (!f.endsWith('.ts') || f.endsWith('.test.ts')) continue;
    const src = fs.readFileSync(path.join(ROOT_DIR, 'server', f), 'utf8');
    for (const m of src.matchAll(/webStateFile\('([^']+)'\)/g)) names.add(m[1]);
  }
  assert.ok(names.size >= 2, `found ${[...names]}`);
  for (const name of names) {
    for (const p of [name, `${name}.tmp.123.456`, `${name}.unreadable-2026-01-01T00-00-00-000Z`]) {
      const r = spawnSync('git', ['check-ignore', '-q', p], { cwd: ROOT_DIR });
      assert.equal(r.status, 0, `${p} is not ignored`);
    }
  }
});
