import test from 'node:test';
import assert from 'node:assert/strict';
import { ATTACH_ACCEPT, prepareTextAttachment } from './turnExecutionHelpers.ts';

test('a dropped .docx/.zip (binary) is refused instead of being sent as garbage text', () => {
  const zipLike = 'PK\u0003\u0004\u0014\u0000\u0006\u0000word/document.xml��\u0000\u0000';
  const out = prepareTextAttachment(zipLike, 'report.docx');
  assert.equal(out.ok, false);
});

test('a long text file is cut with a note the user sees, not silently', () => {
  const out = prepareTextAttachment('a'.repeat(60_000), 'big.log');
  assert.equal(out.ok, true);
  if (out.ok) {
    assert.equal(out.truncated, true);
    assert.ok(out.excerpt.length <= 48_000 + 200);
    assert.match(out.excerpt, /truncated/i);
  }
});

test('Vietnamese UTF-8 text is fine', () => {
  const out = prepareTextAttachment('Xin chào thế giới\nKế hoạch', 'ghi-chu.md');
  assert.deepEqual(out, { ok: true, excerpt: 'Xin chào thế giới\nKế hoạch', truncated: false });
});

test('the file picker offers common code and config files, not only a handful', () => {
  for (const ext of ['.java', '.c', '.cpp', '.h', '.html', '.css', '.yaml', '.yml', '.toml', '.sh', '.sql', '.xml', '.kt', '.swift', '.rb', '.php']) {
    assert.ok(ATTACH_ACCEPT.split(',').includes(ext), ext);
  }
});
