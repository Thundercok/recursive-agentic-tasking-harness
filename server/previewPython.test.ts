import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { registerArtifactRoutes } from './artifactRoutes.ts';

// The PDF and .docx previews ran the system `python3`, not the Python the rat bridge uses (RAT_PYTHON_BIN or the
// checkout's .venv): a PDF renderer installed with rat was not found. They now run that Python, and python3 when it
// cannot be started.

async function serve(t: test.TestContext, bin: string | undefined) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-preview-py-'));
  const saved = process.env.RAT_PYTHON_BIN;
  if (bin === undefined) delete process.env.RAT_PYTHON_BIN;
  else process.env.RAT_PYTHON_BIN = bin;
  const app = express();
  registerArtifactRoutes(app, [dir]);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => {
    server.close();
    if (saved === undefined) delete process.env.RAT_PYTHON_BIN;
    else process.env.RAT_PYTHON_BIN = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const pdf = path.join(dir, 'a.pdf');
  fs.writeFileSync(pdf, '%PDF-1.4\n%%EOF\n');
  const preview = async (p: string) =>
    (await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat/preview?path=${encodeURIComponent(p)}`)).json()) as {
      ok: boolean;
      kind?: string;
    };
  return { dir, pdf, preview };
}

function recordingPython(dir: string): { bin: string; marker: string } {
  const marker = path.join(dir, 'ran');
  const bin = path.join(dir, 'py');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" >> '${marker}'\nexec python3 "$@"\n`, { mode: 0o755 });
  return { bin, marker };
}

test('the PDF preview runs the rat bridge Python', { skip: process.platform === 'win32' && 'sh script' }, async (t) => {
  const { dir, pdf, preview } = await serve(t, undefined);
  const { bin, marker } = recordingPython(dir);
  process.env.RAT_PYTHON_BIN = bin;
  const out = await preview(pdf);
  assert.equal(out.ok, true);
  assert.equal(out.kind, 'pdf');
  assert.ok(fs.existsSync(marker), 'the preview did not run RAT_PYTHON_BIN');
});

test('a bridge Python that cannot start falls back to python3', async (t) => {
  const { pdf, preview } = await serve(t, '/no/such/python');
  const out = await preview(pdf);
  assert.equal(out.ok, true);
  assert.equal(out.kind, 'pdf');
});
