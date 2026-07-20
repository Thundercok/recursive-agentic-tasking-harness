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
      '        return json.dumps({"found": found, "title": "t", "bullets": [{"term": "a", "detail": "b"}], "primarySourceIndex": 0})',
      'slm_engine = _Eng()',
      'def assistant_engine(): return slm_engine',
    ].join('\n')
  );
}

test('local Q&A reads each passage as far as the panel sends it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-agentp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fakeAgentP(dir);
  process.env.RAT_AGENTP_HOME = dir;
  delete process.env.RAT_AGENTP_PYTHON_BIN;
  const { createLocalPythonAiHelpers } = await import('./localPythonAi.ts');
  const { tryLocalPythonAsk } = createLocalPythonAiHelpers('python3');
  const text = `${'filler words on the page. '.repeat(100)}ANSWER-AT-PAGE-END`; // ~2620 characters
  assert.ok(text.length <= 3000);
  const res = await tryLocalPythonAsk('where is the answer?', [{ docId: 'd', docName: 'a.pdf', pageNumber: 2, text }]);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.ok && res.data.found, true);
});
