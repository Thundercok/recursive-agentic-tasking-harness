import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalPythonAiHelpers } from './localPythonAi.ts';

const posix = process.platform !== 'win32';

// "Xin chào" with the two bytes of "à" (c3 a0) sent in separate writes, as a pipe may deliver them.
function fakePython(dir: string): string {
  const fake = path.join(dir, 'fake-python');
  fs.writeFileSync(
    fake,
    [
      '#!/bin/sh',
      'cat > /dev/null',
      "printf '{\"ok\": true, \"engine\": \"opus-mt\", \"model\": \"m\", \"translatedText\": \"Xin ch\\303'",
      'sleep 0.2',
      "printf '\\240o th\\341\\272\\277 gi\\341\\273\\233i\"}\\n'",
    ].join('\n'),
    { mode: 0o755 },
  );
  return fake;
}

test('local translation keeps a character split across two output chunks', { skip: !posix }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-utf8-'));
  const prev = process.env.RAT_AGENTP_PYTHON_BIN;
  delete process.env.RAT_AGENTP_PYTHON_BIN;
  try {
    const { tryLocalPythonTranslate } = createLocalPythonAiHelpers(fakePython(dir));
    const res = await tryLocalPythonTranslate('hello world', 'en', 'vi');
    assert.equal(res.ok, true);
    assert.equal(res.ok && res.translatedText, 'Xin chào thế giới');
  } finally {
    if (prev !== undefined) process.env.RAT_AGENTP_PYTHON_BIN = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
