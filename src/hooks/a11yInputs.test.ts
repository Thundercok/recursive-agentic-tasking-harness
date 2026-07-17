import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

test('every text field has a label, not only a placeholder that disappears once you type', () => {
  const missing: string[] = [];
  for (const dir of ['components', 'tools']) {
    for (const file of fs.readdirSync(path.join(root, dir))) {
      if (!file.endsWith('.tsx')) continue;
      const src = fs.readFileSync(path.join(root, dir, file), 'utf8');
      for (const m of src.matchAll(/<(input|textarea|select)\b/g)) {
        const end = src.indexOf('/>', m.index);
        const close = m[1] === 'select' ? src.indexOf('>', src.indexOf('onChange', m.index)) : end;
        const attrs = src.slice(m.index, close === -1 ? end : close);
        if (/type="(?:hidden|file)"/.test(attrs)) continue;
        if (/aria-label|aria-labelledby/.test(attrs)) continue;
        const id = attrs.match(/\bid="([^"]+)"/);
        if (id && src.includes(`htmlFor="${id[1]}"`)) continue;
        const before = src.slice(Math.max(0, m.index - 400), m.index);
        const open = before.lastIndexOf('<label');
        if (open !== -1 && before.indexOf('</label>', open) === -1) continue;
        missing.push(`${dir}/${file}:${src.slice(0, m.index).split('\n').length}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});
