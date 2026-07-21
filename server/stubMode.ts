import fs from 'node:fs';
import type { Express, Response } from 'express';
import { webStateFile } from './env.ts';
import type { AskPassagePayload } from './localPythonAi.ts';
import type { TokenDietLedger } from '../src/engine/tokenDiet.ts';

const STUB_MODE_FILE = webStateFile('.rat_stub_mode.json');
export const STUB_MODEL_LABEL = 'stub/rat-local';

interface StubModeDiskState {
  enabled: boolean;
  updatedAt: string;
}

function parseBoolEnv(raw: string | undefined): boolean | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes' || v === 'on') return true;
  if (v === '0' || v === 'false' || v === 'no' || v === 'off') return false;
  return null;
}

/** RAT_STUB_MODE set to a word the desk does not know: it was ignored silently and real agents ran. */
export function stubModeEnvProblem(): string | null {
  const raw = process.env.RAT_STUB_MODE;
  if (!raw || !raw.trim() || parseBoolEnv(raw) !== null) return null;
  return `RAT_STUB_MODE="${raw}" is not understood, so it is ignored and real agents run. Use 1 or 0 (also true/false, yes/no, on/off).`;
}

function readStubModeDisk(): boolean | null {
  try {
    if (!fs.existsSync(STUB_MODE_FILE)) return null;
    const parsed = JSON.parse(fs.readFileSync(STUB_MODE_FILE, 'utf8')) as Partial<StubModeDiskState>;
    return typeof parsed.enabled === 'boolean' ? parsed.enabled : null;
  } catch {
    return null;
  }
}

function writeStubModeDisk(enabled: boolean): void {
  const payload: StubModeDiskState = {
    enabled,
    updatedAt: new Date().toISOString(),
  };
  const tmp = `${STUB_MODE_FILE}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmp, STUB_MODE_FILE);
}

let cachedStubMode: boolean | null = null;

export function isStubModeEnabled(): boolean {
  const envVal = parseBoolEnv(process.env.RAT_STUB_MODE);
  if (envVal !== null) return envVal;
  if (cachedStubMode !== null) return cachedStubMode;
  const diskVal = readStubModeDisk();
  if (diskVal !== null) {
    cachedStubMode = diskVal;
    return diskVal;
  }
  return false;
}

export function setStubModeEnabled(enabled: boolean): boolean {
  const normalized = Boolean(enabled);
  cachedStubMode = normalized;
  try {
    writeStubModeDisk(normalized);
  } catch {
    // Keep in-memory state even on read-only filesystems
  }
  return normalized;
}

export function registerStubModeRoutes(app: Express): void {
  app.get('/api/stub-mode', (_req, res) => {
    const envOverride = parseBoolEnv(process.env.RAT_STUB_MODE);
    const envProblem = stubModeEnvProblem();
    res.json({
      ok: true,
      enabled: isStubModeEnabled(),
      lockedByEnv: envOverride !== null,
      model: STUB_MODEL_LABEL,
      ...(envProblem ? { envProblem } : {}),
    });
  });

  app.post('/api/stub-mode', (req, res) => {
    const body = (req.body ?? {}) as { enabled?: unknown };
    if (typeof body.enabled !== 'boolean') {
      res.status(400).json({ ok: false, error: 'Field "enabled" (boolean) is required.' });
      return;
    }
    const envOverride = parseBoolEnv(process.env.RAT_STUB_MODE);
    if (envOverride !== null) {
      res.status(409).json({
        ok: false,
        enabled: envOverride,
        lockedByEnv: true,
        error: 'Stubs mode is currently locked by the RAT_STUB_MODE environment variable.',
      });
      return;
    }
    const next = setStubModeEnabled(body.enabled);
    res.json({
      ok: true,
      enabled: next,
      lockedByEnv: false,
      model: STUB_MODEL_LABEL,
    });
  });
}

function summarizePrompt(prompt: string, maxLen = 84): string {
  const clean = prompt.replace(/\s+/g, ' ').trim();
  if (!clean) return 'your request';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function extractKeywords(text: string): string[] {
  const stop = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'about',
    'what', 'when', 'where', 'which', 'how', 'make', 'build', 'create', 'update',
    'file', 'code', 'test', 'please', 'need', 'want', 'just', 'here', 'mode',
  ]);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stop.has(w));
  return Array.from(new Set(tokens)).slice(0, 6);
}

export function buildStubChatMarkdown(opts: {
  prompt: string;
  mode: string;
  projectName: string;
  attachmentNames: string[];
}): string {
  const snippet = summarizePrompt(opts.prompt, 96);
  const mode = opts.mode || 'build';
  const attachLine =
    opts.attachmentNames.length > 0
      ? `\n- **Attached context:** ${opts.attachmentNames.map((n) => `\`${n}\``).join(', ')}`
      : '';

  if (mode === 'plan') {
    return [
      `**[Stubs Mode · Plan]** Zero-API dry run for **${opts.projectName}**.`,
      '',
      `### Plan for "${snippet}"`,
      `1. Inspect relevant workspace modules and isolate entry points.${attachLine}`,
      '2. Implement the minimal change behind a deterministic unit test.',
      '3. Run `npm test` and typecheck (`tsc --noEmit`) to verify zero regressions.',
      '',
      '<ask>',
      'Which approach should we simulate next?',
      '1. Implement minimal vertical slice with unit tests *',
      '2. Draft architecture trade-off comparison first',
      '3. Run multi-agent parallel Race comparison',
      '</ask>',
    ].join('\n');
  }

  if (mode === 'architect') {
    return [
      `**[Stubs Mode · Architect]** Zero-API architecture preview for **${opts.projectName}**.`,
      '',
      `For "${snippet}":${attachLine}`,
      '',
      '| Boundary | Responsibility | Verification |',
      '| --- | --- | --- |',
      '| API Route | Input validation & stub/live dispatch | Contract test |',
      '| Core Engine | Pure deterministic state transitions | Unit test |',
      '| UI Surface | Minimal controls & streaming render | Typecheck + smoke |',
      '',
      'All external paid model calls are bypassed while **Stubs Mode** is active.',
    ].join('\n');
  }

  if (mode === 'ask') {
    return [
      `**[Stubs Mode · Ask]** Local deterministic response (no paid API called).`,
      '',
      `You asked about **"${snippet}"** inside **${opts.projectName}**.${attachLine}`,
      '',
      '- External cloud models are completely bypassed.',
      '- Streaming SSE, markdown rendering, copy controls, and conversation history behave identically to live mode.',
      '- Toggle **Stubs** off in the top bar whenever you want to switch back to live Gemini or local CLIs.',
    ].join('\n');
  }

  // Default: build mode
  const kw = extractKeywords(opts.prompt)[0] || 'handler';
  return [
    `**[Stubs Mode · Build]** Local simulated response for **${opts.projectName}** (0 paid API calls).`,
    '',
    `Simulated implementation sketch for **"${snippet}"**:${attachLine}`,
    '',
    '```ts',
    `export function run_${kw.replace(/[^a-z0-9_]/gi, '_')}(input: string): { ok: boolean; result: string } {`,
    '  const cleaned = input.trim();',
    '  if (!cleaned) return { ok: false, result: "" };',
    `  return { ok: true, result: \`[stub] processed: \${cleaned}\` };`,
    '}',
    '```',
    '',
    '- **Verification:** Ready to test streaming, code copy, notes export, and inspector traces offline.',
  ].join('\n');
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function streamStubChatResponse(opts: {
  res: Response;
  prompt: string;
  mode: string;
  projectName: string;
  attachmentNames: string[];
  bypassDiet: boolean;
  dietSummary?: {
    savedTokens: number;
    dedupSavedTokens: number;
    sliceSavedTokens: number;
    logSavedTokens: number;
    events: unknown[];
  };
  isDisconnected: () => boolean;
}): Promise<void> {
  const { res, isDisconnected } = opts;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const writeEvent = (payload: Record<string, unknown>) => {
    if (!isDisconnected() && !res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  const fullText = buildStubChatMarkdown({
    prompt: opts.prompt,
    mode: opts.mode,
    projectName: opts.projectName,
    attachmentNames: opts.attachmentNames,
  });

  // Stream in realistic ~28-char chunks so streaming UI & stop controls can be tested smoothly
  const chunkSize = 28;
  try {
    for (let i = 0; i < fullText.length; i += chunkSize) {
      if (isDisconnected() || res.writableEnded) break;
      const delta = fullText.slice(i, i + chunkSize);
      writeEvent({ type: 'delta', text: delta, delta, model: STUB_MODEL_LABEL });
      await sleep(16);
    }

    if (!isDisconnected() && !res.writableEnded) {
      writeEvent({
        type: 'diet',
        bypassed: opts.bypassDiet,
        savedTokens: opts.dietSummary?.savedTokens ?? 0,
        dedupSavedTokens: opts.dietSummary?.dedupSavedTokens ?? 0,
        sliceSavedTokens: opts.dietSummary?.sliceSavedTokens ?? 0,
        logSavedTokens: opts.dietSummary?.logSavedTokens ?? 0,
        cacheReadTokens: 0,
        events: opts.dietSummary?.events ?? [],
      });
      writeEvent({
        type: 'done',
        done: true,
        model: STUB_MODEL_LABEL,
        tokens: 0,
        stub: true,
      });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
}

export function buildStubCoreStatus(webDiet: TokenDietLedger): Record<string, unknown> {
  const stubLanes = [
    { name: 'agy-claude', note: 'stub · 0 API cost' },
    { name: 'agy-gemini', note: 'stub · 0 API cost' },
    { name: 'ollama', note: 'stub · local zero-cost' },
    { name: 'gemini', note: 'stub · 0 API cost' },
  ];
  return {
    available: true,
    stub_mode: true,
    auto_triage: true,
    local_model: STUB_MODEL_LABEL,
    credits: null,
    lean_mode: true,
    assist_mode: true,
    chat_health: {
      level: 'fresh',
      score: 96,
      syndrome: 'stub-ready',
      reason: 'Stubs mode active — zero paid API calls.',
      prescription: 'Test chat, races, diffs, and terminal flows freely.',
      recommended_cmd: null,
      burn_per_turn: 0,
      est_turns_left: 999,
      signal_pct: 100,
      cache_hit_pct: 100,
      turn_count: 0,
      tokens_used: 0,
      token_cap: 128000,
    },
    diet_savings: webDiet,
    route: {
      agent: 'gemini',
      reason: 'Stubs mode active (zero paid API)',
      triaged_local: true,
    },
    runtimes: stubLanes.map((lane) => ({
      name: lane.name,
      available: true,
      healthy: true,
      note: lane.note,
      d7_rem: 100,
      h5_rem: 100,
      quota_source: 'unlimited',
      quota_age_seconds: 0,
      eta_seconds: null,
    })),
  };
}

function buildSampleDiff(prompt: string, lane: string): string {
  const kw = extractKeywords(prompt)[0] || 'feature';
  return [
    `diff --git a/src/stub_${kw}.ts b/src/stub_${kw}.ts`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/src/stub_${kw}.ts`,
    '@@ -0,0 +1,6 @@',
    `+// Simulated diff generated by ${lane} in Stubs Mode (no files modified)`,
    `+export function stub_${kw}(input: string): string {`,
    '+  return `[stub] ${input.trim()}`;',
    '+}',
  ].join('\n');
}

export function buildStubCoreRunResult(opts: {
  prompt: string;
  pinnedAgent: string | null;
  raceAgents: string[];
  mode: string;
}): Record<string, unknown> {
  const isRace = opts.raceAgents.length >= 2;
  const lanes = isRace ? opts.raceAgents : [opts.pinnedAgent || 'gemini'];
  const stamp = Date.now();
  const snippet = summarizePrompt(opts.prompt, 84);

  const candidates = lanes.map((lane, idx) => {
    const taskId = `stub-${lane}-${stamp}-${idx + 1}`;
    const seconds = Number((0.28 + idx * 0.14).toFixed(2));
    const diff = opts.mode === 'build' ? buildSampleDiff(opts.prompt, lane) : '';
    const response = [
      `**[Stubs Mode · ${lane} · ${opts.mode}]** Completed simulated run with zero paid API usage.`,
      '',
      `Prompt: "${snippet}"`,
      '',
      idx === 0
        ? '- Selected as verified winner with deterministic checks passing.'
        : `- Completed alternate candidate path on \`${lane}\` for side-by-side comparison.`,
    ].join('\n');

    return {
      task_id: taskId,
      agent: lane,
      version: STUB_MODEL_LABEL,
      verdict: idx === 0 ? 'verified' : 'low',
      exit_code: 0,
      seconds,
      tokens: 0,
      response,
      diff,
      unsupported_claims: [],
      is_winner: idx === 0,
    };
  });

  const winner = candidates[0];
  return {
    ok: true,
    available: true,
    stub: true,
    mode: isRace ? 'race' : 'single',
    winner,
    candidates,
    case_report: {
      case_id: winner.task_id,
      status: 'solved',
      answer: winner.response,
      claims: [
        {
          statement: `Simulated ${isRace ? 'parallel race' : 'single lane'} execution in Stubs Mode without paid API calls.`,
          verified: true,
          evidence: `stub:${winner.agent}`,
        },
      ],
      cost: {
        tokens: 0,
        seconds: winner.seconds,
        agents: candidates.map((c) => ({ name: c.agent, version: STUB_MODEL_LABEL })),
      },
      verifier_verdict: {
        status: 'verified',
        unsupported_claims: [],
      },
    },
  };
}

export async function streamStubCoreRun(opts: {
  prompt: string;
  pinnedAgent: string | null;
  raceAgents: string[];
  mode: string;
  writeSse: (event: string, data: unknown) => void;
  signal: AbortSignal;
}): Promise<void> {
  const isRace = opts.raceAgents.length >= 2;
  const lanes = isRace ? opts.raceAgents : [opts.pinnedAgent || 'gemini'];

  opts.writeSse('progress', {
    phase: 'planning',
    detail: isRace
      ? `Stubs Mode: staging ${lanes.length} simulated lanes (${lanes.join(', ')})`
      : `Stubs Mode: routing to ${lanes[0]}`,
    completedLanes: 0,
    totalLanes: lanes.length,
  });

  await sleep(90, opts.signal);
  if (opts.signal.aborted) return;

  for (let i = 0; i < lanes.length; i += 1) {
    if (opts.signal.aborted) return;
    opts.writeSse('progress', {
      phase: 'running',
      lane: lanes[i],
      laneStatus: 'running',
      detail: `${lanes[i]}: running stub (${opts.mode})`,
      completedLanes: i,
      totalLanes: lanes.length,
    });
    await sleep(140, opts.signal);
    if (opts.signal.aborted) return;
    opts.writeSse('progress', {
      phase: i + 1 === lanes.length ? 'verifying' : 'running',
      lane: lanes[i],
      laneStatus: 'done',
      detail: `${lanes[i]}: verified (0 paid API)`,
      completedLanes: i + 1,
      totalLanes: lanes.length,
    });
  }

  await sleep(70, opts.signal);
  if (opts.signal.aborted) return;

  opts.writeSse(
    'result',
    buildStubCoreRunResult({
      prompt: opts.prompt,
      pinnedAgent: opts.pinnedAgent,
      raceAgents: opts.raceAgents,
      mode: opts.mode,
    })
  );
}

export function buildStubAskResult(query: string, passages: AskPassagePayload[]): Record<string, unknown> {
  const keywords = extractKeywords(query);
  let bestIdx = 0;
  let bestScore = -1;

  passages.forEach((p, idx) => {
    const hay = `${p.docName} ${p.heading || ''} ${p.text}`.toLowerCase();
    let score = 0;
    for (const kw of keywords) {
      if (hay.includes(kw)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  });

  const primary = passages[bestIdx] || passages[0];
  const sentences = primary.text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const bullets = (sentences.length > 0 ? sentences.slice(0, 3) : [primary.text.slice(0, 180)]).map(
    (excerpt, idx) => ({
      term: idx === 0 ? 'Matched Excerpt' : `Context ${idx + 1}`,
      detail: excerpt.slice(0, 220),
    })
  );

  return {
    found: true,
    title: `[Stub] ${primary.heading || primary.docName} (p. ${primary.pageNumber})`,
    bullets,
    primarySourceIndex: bestIdx,
    sectionLabel: primary.heading || `Page ${primary.pageNumber}`,
    source: 'stub',
    engine: 'stub-local',
    model: 'stub/qa-local',
  };
}

export function buildStubTranslateResult(
  text: string,
  direction: 'en-vi' | 'vi-en'
): Record<string, unknown> {
  const label = direction === 'vi-en' ? 'VI -> EN' : 'EN -> VI';
  const keywords = extractKeywords(text).slice(0, 4);
  return {
    direction,
    translatedText: `[Stub ${label} · 0 paid API]\n${text}`,
    glossary: keywords.map((kw) => ({
      source: kw,
      target: kw,
      note: 'Stub glossary term (offline test mode)',
    })),
    source: 'stub',
    engine: 'stub-local',
    model: 'stub/translate-local',
  };
}

function extractUserPromptFromFramed(raw: string): string {
  let text = raw.trim();
  const marker = 'Current user request:';
  const markerIdx = text.lastIndexOf(marker);
  if (markerIdx >= 0) {
    text = text.slice(markerIdx + marker.length).trim();
  } else {
    // Strip leading [REPLY STYLE: ...] and [MODE: ...] blocks injected by rat
    while (/^\[(?:REPLY STYLE|MODE):[\s\S]*?\]/.test(text)) {
      text = text.replace(/^\[(?:REPLY STYLE|MODE):[\s\S]*?\]\s*/, '').trim();
    }
  }
  return text || raw.trim();
}

export function buildStubTerminalGeminiReply(prompt: string, model?: string): {
  text: string;
  model: string;
} {
  const userRequest = extractUserPromptFromFramed(prompt);
  const snippet = summarizePrompt(userRequest, 100);
  return {
    model: model ? `stub/${model}` : STUB_MODEL_LABEL,
    text: [
      `[rat stub] Received: "${snippet}"`,
      '- Stubs Mode is ON (0 paid API calls).',
      '- Real bash PTY, `rat` TUI, and window resizing are live.',
    ].join('\n'),
  };
}
