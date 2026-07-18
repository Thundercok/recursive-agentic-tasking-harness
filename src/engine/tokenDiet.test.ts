import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  INVARIANT_CHAT_SYSTEM_INSTRUCTION,
  compressLogOutput,
  computeDietSummary,
  detectCodeLanguage,
  extractCodeSymbols,
  looksLikeLogText,
  mergeDietLedgers,
  optimizeChatTurnForCacheAndDiet,
  sliceCodeToOutline,
} from './tokenDiet.ts';

function buildLongTsSource(): string {
  const fnBody = Array.from({ length: 65 }, (_, i) => `  const item${i} = n + ${i}; // { ignored }`).join('\n');
  const otherBody = Array.from({ length: 65 }, (_, i) => `  const other${i} = x * ${i};`).join('\n');
  return [
    'export interface BudgetPolicy {',
    '  maxTokens: number;',
    '}',
    '',
    'export class TokenGuard {',
    '  /* comment with } brace */',
    '  async enforceBudget(n: number): Promise<number> {',
    fnBody,
    '    return item64;',
    '  }',
    '}',
    '',
    'export function unrelatedHelper(x: number): number {',
    otherBody,
    '  return other64;',
    '}',
  ].join('\n');
}

function buildLongRustSource(): string {
  const lines = Array.from({ length: 120 }, (_, i) => `        let _v${i} = count + ${i};`);
  return [
    'pub struct Slicer {',
    '    limit: usize,',
    '}',
    'impl Slicer {',
    '    pub fn trim_slice(&self, count: usize) -> usize {',
    ...lines,
    '        self.limit.min(count)',
    '    }',
    '}',
  ].join('\n');
}

function buildLongGoSource(): string {
  const lines = Array.from({ length: 120 }, (_, i) => `    _ = len(path) + ${i}`);
  return [
    'package slicer',
    'type Index struct {',
    '    Root string',
    '}',
    'func (idx *Index) FindSymbol(path string) string {',
    ...lines,
    '    return path',
    '}',
  ].join('\n');
}

describe('Multi-language code slicing (TS, JS, Rust, Go, Python)', () => {
  it('detects languages and extracts symbols accurately', () => {
    assert.equal(detectCodeLanguage('guard.ts'), 'typescript');
    assert.equal(detectCodeLanguage('app.jsx'), 'javascript');
    assert.equal(detectCodeLanguage('lib.rs'), 'rust');
    assert.equal(detectCodeLanguage('server.go'), 'go');
    assert.equal(detectCodeLanguage('cli.py'), 'python');

    const tsSyms = extractCodeSymbols(buildLongTsSource(), 'typescript');
    assert.ok(tsSyms.some((s) => s.qualname === 'TokenGuard.enforceBudget'));
    assert.ok(tsSyms.some((s) => s.qualname === 'unrelatedHelper'));

    const rsSyms = extractCodeSymbols(buildLongRustSource(), 'rust');
    assert.ok(rsSyms.some((s) => s.qualname === 'Slicer.trim_slice'));

    const goSyms = extractCodeSymbols(buildLongGoSource(), 'go');
    assert.ok(goSyms.some((s) => s.qualname === 'Index.FindSymbol'));
  });

  it('condenses large code files to outline + prompt-matched symbol body', () => {
    const src = buildLongTsSource();
    const res = sliceCodeToOutline(src, 'guard.ts', 'please inspect enforceBudget overflow');
    assert.equal(res.sliced, true);
    assert.ok(res.savedTokens > 100);
    assert.match(res.text, /\[typescript outline:/);
    assert.match(res.text, /Matched Symbol Bodies/);
    assert.match(res.text, /enforceBudget/);
    assert.doesNotMatch(res.text, /const other64 = x \* 64;/);
  });
});

describe('Structural log and tool-output compression', () => {
  it('strips ANSI, collapses repeats, folds passing tests, and preserves failures', () => {
    const rawLog = [
      ...Array.from({ length: 42 }, (_, i) => `\x1b[32mPASS\x1b[0m src/spec_${i}.test.ts`),
      ...Array.from({ length: 10 }, () => 'Compiling rat v0.1.0 (14ms)'),
      'FAIL src/auth.test.ts',
      'AssertionError: Expected 200, Received 500',
      'Tests 42 passed, 1 failed',
    ].join('\n');

    assert.equal(looksLikeLogText(rawLog), true);
    const out = compressLogOutput(rawLog, { label: 'vitest.log' });
    assert.equal(out.compressed, true);
    assert.ok(out.savedTokens > 40);
    assert.doesNotMatch(out.text, /\x1b\[/);
    assert.match(out.text, /FAIL src\/auth\.test\.ts/);
    assert.match(out.text, /AssertionError: Expected 200, Received 500/);
    assert.match(out.text, /×10/);
    assert.match(out.text, /passing\/chatter lines folded/);
  });

  it('truncates oversized single-line payloads safely', () => {
    const hugeJson = `{"records":[${Array.from({ length: 400 }, (_, i) => `{"id":${i},"v":"payload"}`).join(',')}]}`;
    const out = compressLogOutput(hugeJson, { maxChars: 1200, label: 'dump.json' });
    assert.equal(out.compressed, true);
    assert.ok(out.savedTokens > 200);
    assert.match(out.text, /omitted .* chars/);
  });
});

describe('Cache-stable prompt layout, deduplication, and bypass', () => {
  it('keeps Zone-A systemInstruction byte-identical across mode and project changes', () => {
    const buildTurn = optimizeChatTurnForCacheAndDiet({
      messages: [{ role: 'user', content: 'Refactor the scheduler' }],
      projectName: 'Project Alpha',
      mode: 'build',
      docSummary: 'arch.md',
    });
    const planTurn = optimizeChatTurnForCacheAndDiet({
      messages: [{ role: 'user', content: 'Refactor the scheduler' }],
      projectName: 'Project Beta',
      mode: 'plan',
      docSummary: 'none',
    });

    assert.equal(buildTurn.systemInstruction, INVARIANT_CHAT_SYSTEM_INSTRUCTION);
    assert.equal(planTurn.systemInstruction, INVARIANT_CHAT_SYSTEM_INSTRUCTION);
    const lastBuildPart = buildTurn.contents[0].parts.find((p) => 'text' in p) as { text: string };
    const lastPlanPart = planTurn.contents[0].parts.find((p) => 'text' in p) as { text: string };
    assert.match(lastBuildPart.text, /\[MODE: BUILD\]/);
    assert.match(lastPlanPart.text, /\[MODE: PLAN\]/);
  });

  it('deduplicates repeated attached files and slices large code attachments unless bypassed', () => {
    const tsSource = buildLongTsSource();
    const attachedBlock = `Check enforceBudget\n\n[Attached context]\nFile: guard.ts\n${tsSource}`;

    const autoRes = optimizeChatTurnForCacheAndDiet({
      messages: [
        { role: 'user', content: attachedBlock },
        { role: 'model', content: 'Looks good.' },
        { role: 'user', content: attachedBlock },
      ],
      projectName: 'RAT',
      mode: 'build',
      docSummary: 'none',
    });

    assert.equal(autoRes.bypassed, false);
    assert.ok(autoRes.sliceSavedTokens > 100);
    assert.ok(autoRes.dedupSavedTokens > 100);
    assert.ok(autoRes.events.some((e) => e.strategy === 'code_slice'));
    assert.ok(autoRes.events.some((e) => e.strategy === 'cache_dedup'));

    const rawRes = optimizeChatTurnForCacheAndDiet({
      messages: [
        { role: 'user', content: attachedBlock },
        { role: 'model', content: 'Looks good.' },
        { role: 'user', content: attachedBlock },
      ],
      projectName: 'RAT',
      mode: 'build',
      docSummary: 'none',
      bypassDiet: true,
    });

    assert.equal(rawRes.bypassed, true);
    assert.equal(rawRes.totalSavedTokens, 0);
    assert.equal(rawRes.events.length, 0);
  });
});

describe('Ledger merging and UI breakdown summary', () => {
  it('merges Web Desk and rat ledgers and computes percentage + 4 strategy groups', () => {
    const merged = mergeDietLedgers(
      {
        dedup_saved_tokens: 1200,
        slice_saved_tokens: 800,
        log_compress_saved_tokens: 500,
        baseline_input_tokens: 6000,
        recent_events: [
          {
            id: 'ev-1',
            timestamp: '2026-12-09T10:00:00Z',
            strategy: 'code_slice',
            label: 'guard.ts',
            original_tokens: 1000,
            compressed_tokens: 200,
            saved_tokens: 800,
          },
        ],
      },
      {
        cache_read_tokens: 600,
        radar_saved_tokens: 400,
        handoff_saved_tokens: 500,
        baseline_input_tokens: 4000,
        recent_events: [
          {
            id: 'ev-2',
            timestamp: '2026-12-09T10:05:00Z',
            strategy: 'log_compress',
            label: 'pytest',
            original_tokens: 700,
            compressed_tokens: 200,
            saved_tokens: 500,
          },
        ],
      }
    );

    assert.equal(merged.total_saved_tokens, 4000);
    assert.equal(merged.baseline_input_tokens, 10000);
    assert.equal(merged.recent_events[0].id, 'ev-2');

    const summary = computeDietSummary(merged);
    assert.equal(summary.totalSavedTokens, 4000);
    assert.equal(summary.savingsPct, 40);
    assert.equal(summary.groups.length, 4);
    assert.equal(summary.groups.find((g) => g.id === 'cache_dedup')?.tokens, 1800);
    assert.equal(summary.groups.find((g) => g.id === 'code_slice')?.tokens, 1200);
    assert.equal(summary.groups.find((g) => g.id === 'log_compress')?.tokens, 500);
    assert.equal(summary.groups.find((g) => g.id === 'compaction')?.tokens, 500);
  });
});

it('a pasted article in long paragraphs is not mistaken for a log and cut in the middle', () => {
  const sentences = Array.from(
    { length: 90 },
    (_, i) => `Câu số ${i + 1} trong bài viết nói về một ý khác nhau để kiểm tra việc giữ nguyên nội dung.`
  );
  const paras = [0, 1, 2, 3, 4, 5].map((k) => sentences.slice(k * 15, k * 15 + 15).join(' '));
  const prose = 'Tóm tắt bài viết sau:\n\n' + paras.join('\n\n');
  assert.equal(looksLikeLogText(prose), false);
  const r = optimizeChatTurnForCacheAndDiet({
    messages: [{ role: 'user', content: prose }],
    projectName: 'x',
    mode: 'build',
    docSummary: '',
  });
  const sent = JSON.stringify(r.contents);
  for (const n of [1, 45, 60, 90]) assert.ok(sent.includes(`Câu số ${n} `), `sentence ${n} reaches the model`);
  assert.equal(r.logSavedTokens, 0);
});

it('a single very long log line without sentences is still treated as a log', () => {
  const line = Array.from({ length: 40 }, (_, i) => `[worker-${i}] GET /api/item/${i} 200 ${i}ms`).join(' | ');
  assert.equal(looksLikeLogText(`${line}\n${line}`), true);
});

it('a long attached code file keeps the body of the function the question names', () => {
  const fns = Array.from(
    { length: 12 },
    (_, i) =>
      `export function step${i}(x: number): number {\n${Array.from({ length: 9 }, (_, j) => `  x = x + ${i * 10 + j}; // line ${j}`).join('\n')}\n  return x;\n}\n`
  ).join('\n');
  const content = `Why does step7 return the wrong value?\n\n[Attached context]\nFile: calc.ts\n${fns}`;
  const r = optimizeChatTurnForCacheAndDiet({
    messages: [{ role: 'user', content }],
    projectName: 'x',
    mode: 'build',
    docSummary: '',
  });
  const sent = JSON.stringify(r.contents);
  assert.ok(sent.includes('x = x + 70;'), 'step7 body is sent');
  assert.ok(!sent.includes('x = x + 10;'), 'unrelated step1 body is not');
});
