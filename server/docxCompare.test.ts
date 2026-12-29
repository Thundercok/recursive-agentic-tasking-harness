import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import type { DocxIntegrityReport } from '../src/engine/docxIntegrity.ts';
import { registerArtifactRoutes } from './artifactRoutes.ts';

const WRITE_DOCX = `
import json, sys, zipfile
from xml.sax.saxutils import escape
path, paras = sys.argv[1], json.loads(sys.argv[2])
body = "".join("<w:p><w:r><w:t>%s</w:t></w:r></w:p>" % escape(p) for p in paras)
with zipfile.ZipFile(path, "w") as z:
    z.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>%s</w:body></w:document>' % body)
`;

async function serve(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-docx-'));
  const app = express();
  registerArtifactRoutes(app, [dir]);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const doc = (name: string, paras: string[]) => {
    execFileSync('python3', ['-c', WRITE_DOCX, path.join(dir, name), JSON.stringify(paras)]);
    return path.join(dir, name);
  };
  const compare = async (output: string, inputs: string[]) => {
    const qs = new URLSearchParams({ output });
    inputs.forEach((p) => qs.append('input', p));
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat/docx-integrity?${qs}`);
    return { status: res.status, ...((await res.json()) as { ok: boolean; report?: DocxIntegrityReport | null }) };
  };
  return { doc, compare };
}

// More paragraphs than the preview shows: the end of a long document was reported as removed
const LONG = Array.from({ length: 450 }, (_, i) => `Paragraph number ${i} of the report.`);

test('a made document is compared with the input it comes from, to its last paragraph', async (t) => {
  const { doc, compare } = await serve(t);
  const template = doc('template.docx', ['Thanks', 'Cover', 'Signature']);
  const source = doc('20261230-045907-354285c2-report.docx', LONG);
  const made = doc('made.docx', ['Cover', ...LONG, 'Thanks']);
  const { report } = await compare(made, [template, source]);
  assert.equal(report?.inputName, 'report.docx');
  assert.deepEqual([report?.unchangedCount, report?.totalBodyParagraphs, report?.alteredBodyParagraphs.length], [450, 450, 0]);
});

test('a changed and a dropped paragraph are both named', async (t) => {
  const { doc, compare } = await serve(t);
  const source = doc('a.docx', ['One stays here.', 'Two will change a bit.', 'Twice.', 'Twice.', 'Four stays here.']);
  const made = doc('b.docx', ['One stays here.', 'Two did change a bit.', 'Twice.', 'Four stays here.']);
  const { report } = await compare(made, [source]);
  assert.deepEqual(report?.alteredBodyParagraphs.map((p) => p.before), ['Two will change a bit.', 'Twice.']);
});

test('no report when none of the inputs is its source, and an error when a file is outside', async (t) => {
  const { doc, compare } = await serve(t);
  const made = doc('b.docx', LONG.slice(0, 5));
  assert.equal((await compare(made, [doc('other.docx', ['Something', 'else', 'altogether'])])).report, null);
  assert.equal((await compare(made, ['/etc/hosts'])).status, 403);
});
