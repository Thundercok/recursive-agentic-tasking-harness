import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The Documents panel sends each passage with up to 3000 characters of its page. Local Q&A (Agent-P's
// model) cut every passage to its first 1800 characters, so an answer at the end of a page was never
// seen by the local model, while Gemini read it whole.

function fakeAgentP(dir: string): void {
  const pkg = path.join(dir, 'agent_p', 'engine');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agent_p', '__init__.py'), '');
  fs.writeFileSync(path.join(pkg, '__init__.py'), '');
  fs.writeFileSync(
    path.join(pkg, 'slm.py'),
    [
      'import json',
      'class _Eng:',
      '    model = "fake-slm"',
      '    def is_service_running(self): return True',
      '    def is_model_installed(self): return True',
      '    def generate(self, prompt, system_prompt, json_format, timeout):',
      '        found = "ANSWER-AT-PAGE-END" in prompt',
      '        idx = "Source 2" if "SOURCE-AS-TEXT" in prompt else 0',
      '        return json.dumps({"found": found or idx != 0, "title": "t", "bullets": [{"term": "a", "detail": "b"}], "primarySourceIndex": idx})',
      'slm_engine = _Eng()',
      'def assistant_engine(): return slm_engine',
    ].join('\n')
  );
}

// RAT_AGENTP_HOME is read once, when localPythonAi.ts loads: one fake Agent-P for the whole file.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-agentp-'));
fakeAgentP(dir);
process.env.RAT_AGENTP_HOME = dir;
delete process.env.RAT_AGENTP_PYTHON_BIN;
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('local Q&A reads each passage as far as the panel sends it', async () => {
  const { createLocalPythonAiHelpers } = await import('./localPythonAi.ts');
  const { tryLocalPythonAsk } = createLocalPythonAiHelpers('python3');
  const text = `${'filler words on the page. '.repeat(100)}ANSWER-AT-PAGE-END`; // ~2620 characters
  assert.ok(text.length <= 3000);
  const res = await tryLocalPythonAsk('where is the answer?', [{ docId: 'd', docName: 'a.pdf', pageNumber: 2, text }]);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.ok && res.data.found, true);
});

// A small model that wrote "primarySourceIndex": "Source 2" made the whole answer fail with
// "invalid literal for int()", and the panel showed that as the local engine's error.
test('local Q&A keeps an answer whose source index the model wrote as text', async () => {
  const { createLocalPythonAiHelpers } = await import('./localPythonAi.ts');
  const { tryLocalPythonAsk } = createLocalPythonAiHelpers('python3');
  const passages = [
    { docId: 'd', docName: 'a.pdf', pageNumber: 1, text: 'first page' },
    { docId: 'd', docName: 'a.pdf', pageNumber: 2, text: 'SOURCE-AS-TEXT second page' },
  ];
  const res = await tryLocalPythonAsk('which page?', passages);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.ok && res.data.primarySourceIndex, 1);
});
