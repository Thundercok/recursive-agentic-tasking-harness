import type { Express } from 'express';
import { ALLOWED_RAT_CORE_AGENTS, ALLOWED_RAT_EFFORTS, ALLOWED_RAT_MODES, MODEL, localOllamaModel } from './env.ts';
import { secretRefusal } from './secretGuard.ts';
import { getGeminiApiKey } from './gemini.ts';
import { isStubModeEnabled, streamStubTurn } from './stubMode.ts';
import { deskRoute, type createRatCoreExecutors } from './ratCoreExecutors.ts';
import { getRatReadCache } from './ratReadCache.ts';
import { openChatOf } from './openChat.ts';

/** An agent may work for a long time; RAT's own limits end a turn long before this. */
const TURN_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const CHAT_TTL_MS = 1200;
/** The page's own key for a turn it starts (useRepoTurns). */
const TURN_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
const VERDICT_TTL_MS = 60_000;
/** A stopped turn's process ends within about 2 s (killGroup's SIGKILL); a little more for a busy machine. */
const SETTLE_WAIT_MS = 8000;

/** Whether a turn ran, from rat.desk_turn's last line: stopped while it waited for its folder ("cancelled"), nothing
 * ran; any other answer of rat's means the turn was stored (a stopped one ends "cancelled" with what it changed). */
export function turnRan(result: { ok: true; data: unknown } | { ok: false; reason: string }): boolean | null {
  if (!result.ok) return null;
  const data = (result.data ?? {}) as { ok?: unknown; cancelled?: unknown; outcome?: unknown };
  if (data.cancelled === true) return false;
  if (data.ok === true && data.outcome && typeof data.outcome === 'object') return true;
  return null;
}

export function registerRatDiagnosticsChatCliRoutes(
  app: Express,
  executors: ReturnType<typeof createRatCoreExecutors>
): void {
  const { runRatCorePython, runRatCorePythonStream } = executors;
  const cache = getRatReadCache(executors);

  // Whether each turn the page started ran, by the page's own key for it, kept a minute after the turn ends.
  const verdicts = new Map<string, { ran: Promise<boolean | null> }>();
  const expectVerdict = (turnKey: string): ((ran: boolean | null) => void) => {
    let settle: (ran: boolean | null) => void = () => {};
    const ran = new Promise<boolean | null>((resolve) => {
      settle = resolve;
    });
    const entry = { ran };
    verdicts.set(turnKey, entry);
    return (value) => {
      settle(value);
      setTimeout(() => {
        if (verdicts.get(turnKey) === entry) verdicts.delete(turnKey);
      }, VERDICT_TTL_MS).unref();
    };
  };

  // Undo a chat's last turn, in that chat's own project. The diff is RAT's record of the turn, never the caller's.
  app.post('/api/rat/chat/undo', async (req, res) => {
    const { project, chatId } = (req.body ?? {}) as { project?: unknown; chatId?: unknown };
    if (typeof project !== 'string' || !project || typeof chatId !== 'string' || !/^[\w.@-]{1,128}$/.test(chatId)) {
      res.status(400).json({ ok: false, files: [], message: 'project and chatId are required.' });
      return;
    }
    cache.invalidateAll();
    const script = deskRoute('chat_cli.post_rat_chat_undo');
    const result = await runRatCorePython(script, { project, chatId }, 20000);
    cache.invalidateAll();
    if (!result.ok) {
      res.status(502).json({ ok: false, files: [], message: result.reason });
      return;
    }
    res.json(result.data);
  });

  // Server-side metadata for Desk chat titles, pinned chats, pinned plates, and hidden plates.
  let metaWrites: Promise<void> = Promise.resolve();

  app.get('/api/rat/chat/meta', async (_req, res) => {
    const script = deskRoute('chat_cli.get_rat_chat_meta');
    const result = await runRatCorePython(script, {}, 6000);
    if (!result.ok) {
      res.json({ titles: {}, pinnedChats: [], pinnedPlates: [], hiddenPlates: [] });
      return;
    }
    res.json(result.data);
  });

  app.post('/api/rat/chat/meta', async (req, res) => {
    const body = (req.body ?? {}) as {
      titles?: Record<string, string>;
      pinnedChats?: string[];
      pinnedPlates?: string[];
      hiddenPlates?: string[];
    };
    cache.invalidateAll();
    const script = deskRoute('chat_cli.post_rat_chat_meta');
    // One write at a time: each is a read-modify-write of desk_meta.json in its own process, and two at once lost one
    const write = metaWrites.then(() => runRatCorePython(script, body, 6000));
    metaWrites = write.then(() => undefined, () => undefined);
    const result = await write;
    cache.invalidateAll();
    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    res.json(result.data);
  });

  // Load real terminal chat turns + latest diff for a node inside Work Graph (0 tokens).
  app.get('/api/rat/chat', async (req, res) => {
    const project = typeof req.query.project === 'string' ? req.query.project.slice(0, 1024) : '';
    const chatId = typeof req.query.chatId === 'string' ? req.query.chatId.slice(0, 128) : '';
    if (!chatId) {
      res.status(400).json({ available: false, reason: 'chatId is required.', messages: [] });
      return;
    }
    // An older page of a long chat: the turns before this place in it ("N older turns" in the Desk).
    const beforeRaw = typeof req.query.before === 'string' ? Number(req.query.before) : NaN;
    const before = Number.isInteger(beforeRaw) && beforeRaw >= 0 ? beforeRaw : null;
    const script = deskRoute('chat_cli.get_rat_chat');
    const payload = await cache.getOrLoad(
      `chat:${project}:${chatId}${before === null ? '' : `:before=${before}`}`,
      CHAT_TTL_MS,
      async () => {
        const result = await runRatCorePython(script, before === null ? { project, chatId } : { project, chatId, before }, 8000);
        if (!result.ok) {
          return { available: false, reason: result.reason, messages: [], latestDiff: '' };
        }
        return result.data as { available?: boolean };
      },
      (data) => Boolean(data?.available)
    );
    res.json(payload);
  });

  // Opt-in AI Assist for Work Graph (split, simplify, handoff). Only runs when the user clicks a button.
  // Prefers cheap local Ollama or configured Gemini key; falls back cleanly to 0-token local rules.
  app.post('/api/rat/assist', async (req, res) => {
    const body = (req.body ?? {}) as {
      mode?: unknown;
      title?: unknown;
      text?: unknown;
      nodes?: unknown;
      files?: unknown;
    };
    const mode = body.mode === 'split' || body.mode === 'simplify' || body.mode === 'handoff' ? body.mode : '';
    if (!mode) {
      res.status(400).json({ ok: false, error: 'mode must be split, simplify, or handoff.' });
      return;
    }

    cache.invalidateAll();

    const title = typeof body.title === 'string' ? body.title.slice(0, 200) : '';
    const text = typeof body.text === 'string' ? body.text.slice(0, 6000) : '';
    const files = Array.isArray(body.files)
      ? body.files.filter((f): f is string => typeof f === 'string').slice(0, 12)
      : [];
    const nodes = Array.isArray(body.nodes)
      ? body.nodes
          .slice(0, 24)
          .map((n) => {
            const o = (n ?? {}) as Record<string, unknown>;
            return {
              id: String(o.id || ''),
              title: String(o.title || '').slice(0, 160),
              summary: String(o.summary || '').slice(0, 400),
            };
          })
          .filter((n) => n.id)
      : [];

    const geminiKey = getGeminiApiKey();
    const askLlm = async (prompt: string): Promise<{ text: string; engine: string } | null> => {
      // 1. Try local Ollama first (0 cloud quota!)
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 8000);
        const r = await fetch('http://127.0.0.1:11434/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: localOllamaModel(), prompt, stream: false, format: 'json', think: false }),
          signal: ctl.signal,
        });
        clearTimeout(t);
        if (r.ok) {
          const data = (await r.json()) as { response?: string };
          if (data.response && data.response.trim()) return { text: data.response.trim(), engine: 'ollama' };
        }
      } catch {
        // Ollama not running or model missing — fall through
      }

      // 2. Try cheap Gemini flash when API key is configured
      if (geminiKey) {
        try {
          const { getAiClient } = await import('./gemini.ts');
          const ai = getAiClient();
          const resp = await ai.models.generateContent({
            model: MODEL,
            contents: prompt,
            config: { responseMimeType: 'application/json' },
          });
          const out = resp.text?.trim();
          if (out) return { text: out, engine: MODEL };
        } catch {
          // Fall back cleanly to deterministic local result
        }
      }
      return null;
    };

    try {
      if (mode === 'split') {
        const llm = await askLlm(
          `Break this software task into 2 to 4 concrete, independent child subtasks. Return ONLY JSON: {"subtasks":[{"title":"max 6 words","prompt":"clear actionable prompt"}]}.\nTask: ${title}\nDetails: ${text}\nFiles: ${files.join(', ')}`
        );
        if (llm) {
          const parsed = JSON.parse(llm.text) as { subtasks?: Array<{ title?: string; prompt?: string }> };
          const subtasks = (parsed.subtasks ?? [])
            .filter((s) => s && typeof s.title === 'string' && typeof s.prompt === 'string')
            .slice(0, 5)
            .map((s) => ({ title: s.title!.trim().slice(0, 54), prompt: s.prompt!.trim() }));
          if (subtasks.length >= 2) {
            res.json({ ok: true, engine: llm.engine, subtasks });
            return;
          }
        }
        // Deterministic 0-token fallback
        const lines = text
          .split(/\n+/)
          .map((l) => l.replace(/^[-*•\d.)]+\s*/, '').trim())
          .filter((l) => l.length >= 8);
        const fallback =
          lines.length >= 2
            ? lines.slice(0, 4).map((l) => ({ title: l.slice(0, 48), prompt: l }))
            : [
                { title: `Core: ${title}`.slice(0, 48), prompt: `Implement the core change for: ${title}. ${text}`.trim() },
                { title: `Tests: ${title}`.slice(0, 48), prompt: `Add targeted tests and verify: ${title}.` },
              ];
        res.json({ ok: true, engine: 'local', subtasks: fallback });
        return;
      }

      if (mode === 'simplify') {
        const llm = await askLlm(
          `Shorten each task title to 3-6 plain words and summary to 1 concise sentence. Return ONLY JSON: {"updates":[{"id":"...","title":"...","summary":"..."}]}.\nItems: ${JSON.stringify(nodes)}`
        );
        if (llm) {
          const parsed = JSON.parse(llm.text) as { updates?: Array<{ id?: string; title?: string; summary?: string }> };
          const updates = (parsed.updates ?? []).filter(
            (u) => u && typeof u.id === 'string' && (typeof u.title === 'string' || typeof u.summary === 'string')
          );
          if (updates.length > 0) {
            res.json({ ok: true, engine: llm.engine, updates });
            return;
          }
        }
        const updates = nodes.map((n) => ({
          id: n.id,
          title: n.title.replace(/^\[pasted[^\]]*\]\s*/i, '').split(/\s+/).slice(0, 6).join(' '),
          summary: n.summary.split(/(?<=[.!?])\s+/)[0]?.slice(0, 160) || n.summary.slice(0, 160),
        }));
        res.json({ ok: true, engine: 'local', updates });
        return;
      }

      // mode === 'handoff'
      const llm = await askLlm(
        `Write a crisp 3-line handoff note (Done / Left / Watch out) for the next fresh agent session. Return ONLY JSON: {"handoff":"..."}.\nTask: ${title}\nContext: ${text}\nFiles: ${files.join(', ')}`
      );
      if (llm) {
        const parsed = JSON.parse(llm.text) as { handoff?: string };
        if (parsed.handoff && parsed.handoff.trim()) {
          res.json({ ok: true, engine: llm.engine, handoff: parsed.handoff.trim() });
          return;
        }
      }
      const handoff = [
        `Done: ${title}`,
        `Context: ${text.split(/\n+/)[0]?.slice(0, 180) || 'Continuing from parent checkpoint.'}`,
        files.length ? `Watch files: ${files.slice(0, 5).join(', ')}` : 'Watch: verify with project check.',
      ].join('\n');
      res.json({ ok: true, engine: 'local', handoff });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Assist failed' });
    }
  });

  // 6. Answer a blocked needs_you question on a saved /tree run
  app.post('/api/rat-core/trees/:id/answer', async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^[a-f0-9]{4,32}$/.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid tree id.' });
      return;
    }
    const body = (req.body ?? {}) as { answer?: unknown; nodeId?: unknown };
    const answer = typeof body.answer === 'string' ? body.answer.trim() : '';
    const nodeId = typeof body.nodeId === 'string' ? body.nodeId.trim().slice(0, 64) : '';
    if (!answer) {
      res.status(400).json({ ok: false, error: 'Answer cannot be empty.' });
      return;
    }
    if (answer.length > 4000) {
      res.status(400).json({ ok: false, error: 'Answer exceeds 4,000 characters.' });
      return;
    }
    // decide and node patch refuse secrets too; the answer is also written to events.jsonl.
    const secretErr = secretRefusal(answer);
    if (secretErr) {
      res.status(400).json({ ok: false, error: secretErr });
      return;
    }

    cache.invalidateAll();

    const script = deskRoute('chat_cli.post_rat_core_trees_by_id_answer');

    const result = await runRatCorePython(script, { id, nodeId, answer }, 8000);
    cache.invalidateAll();
    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    const data = result.data as { ok: boolean; missing?: boolean; busy?: boolean };
    res.status(data.missing ? 404 : data.busy ? 409 : 200).json(data);
  });

  // Real repo-scoped chat turn execution (SSE) via RatApplication -> WakeupEngine.
  app.post('/api/rat/turn', async (req, res) => {
    const body = (req.body ?? {}) as {
      project?: unknown;
      chatId?: unknown;
      title?: unknown;
      prompt?: unknown;
      agent?: unknown;
      mode?: unknown;
      model?: unknown;
      effort?: unknown;
      beside?: unknown;
      worktree?: unknown;
      turnKey?: unknown;
    };
    const turnKey = typeof body.turnKey === 'string' && TURN_KEY_RE.test(body.turnKey) ? body.turnKey : '';
    const project = typeof body.project === 'string' ? body.project.trim().slice(0, 1024) : '';
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    const chatId = typeof body.chatId === 'string' ? body.chatId.trim().slice(0, 128) : '';
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
    const rawAgent = typeof body.agent === 'string' ? body.agent.trim().toLowerCase() : '';
    const pinnedAgent =
      rawAgent === 'auto' || ALLOWED_RAT_CORE_AGENTS.has(rawAgent) ? rawAgent : null;
    const rawMode = typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : '';
    const mode = ALLOWED_RAT_MODES.has(rawMode) ? rawMode : null;
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim().slice(0, 80) : null;
    const rawEffort = typeof body.effort === 'string' ? body.effort.trim().toLowerCase() : '';
    const effort = ALLOWED_RAT_EFFORTS.has(rawEffort) ? rawEffort : null;
    const beside = Array.isArray(body.beside)
      ? body.beside.filter((c): c is string => typeof c === 'string').slice(0, 20)
      : [];

    if (rawAgent && !pinnedAgent) {
      res.status(400).json({ ok: false, error: `Unknown agent: ${rawAgent}.` });
      return;
    }
    if (!project) {
      res.status(400).json({ ok: false, error: 'project is required.' });
      return;
    }
    if (!prompt) {
      res.status(400).json({ ok: false, error: 'prompt is required.' });
      return;
    }

    cache.invalidateAll();

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeSse = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 15000);
    heartbeat.unref();

    const controller = new AbortController();
    res.on('close', () => {
      clearInterval(heartbeat);
      cache.invalidateAll();
      if (!res.writableEnded) controller.abort();
    });

    if (isStubModeEnabled()) {
      await streamStubTurn({ prompt, project, mode: mode ?? 'build', writeSse, signal: controller.signal });
      clearInterval(heartbeat);
      cache.invalidateAll();
      if (!res.writableEnded) res.end();
      return;
    }

    // Which folder the chat works in, its own settings and the queue per folder are rat/desk_turn.py's
    const script = 'from rat.desk_turn import main; main()';

    const verdict = turnKey ? expectVerdict(turnKey) : null;
    const result = await runRatCorePythonStream(
      script,
      { project, chatId, title, prompt, agent: pinnedAgent, mode, model, effort, beside, worktree: body.worktree === true },
      (evt) => {
        const type = typeof evt.type === 'string' ? evt.type : 'progress';
        const data = evt.data && typeof evt.data === 'object' ? evt.data : evt;
        writeSse(type, data);
      },
      TURN_TIMEOUT_MS,
      controller.signal,
      { settleOnExit: true } // a stopped turn ends by itself, stored or not; the page asks which (/api/rat/turn/settled)
    );
    clearInterval(heartbeat);
    cache.invalidateAll();
    verdict?.(turnRan(result));
    if (controller.signal.aborted) {
      if (chatId) void stopChat(project, chatId); // what it had opened by then is not started either
      return;
    }
    if (!result.ok) {
      writeSse('error', { ok: false, error: result.reason });
    } else {
      writeSse('result', result.data);
    }
    if (!res.writableEnded) res.end();
  });

  // After Stop the page no longer reads the turn's stream: it asks here whether the turn ran (and is stored in the
  // chat) or never started, once the turn's process has ended. true / false, or null when that can't be told.
  app.post('/api/rat/turn/settled', async (req, res) => {
    const { turnKey } = (req.body ?? {}) as { turnKey?: unknown };
    if (typeof turnKey !== 'string' || !TURN_KEY_RE.test(turnKey)) {
      res.status(400).json({ ok: false, error: 'turnKey is required.' });
      return;
    }
    const known = verdicts.get(turnKey);
    if (!known) {
      res.json({ ok: true, ran: null });
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ran = await Promise.race([
      known.ran,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), SETTLE_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    res.json({ ok: true, ran });
  });

  /** Stops a chat wherever it runs, with the smaller chats it opened. */
  const stopChat = (project: string, chatId: string) =>
    runRatCorePython<{ ok: boolean; stopped?: number }>('from rat.desk_turn import main_stop; main_stop()', { project, chatId }, 15000);

  // For a chat this page does not listen to: its runner or a terminal runs it
  app.post('/api/rat/turn/stop', async (req, res) => {
    const { project, chatId } = (req.body ?? {}) as { project?: unknown; chatId?: unknown };
    if (typeof project !== 'string' || !project.trim() || typeof chatId !== 'string' || !chatId.trim()) {
      res.status(400).json({ ok: false, error: 'project and chatId are required.' });
      return;
    }
    cache.invalidateAll();
    const result = await stopChat(project.trim().slice(0, 1024), chatId.trim().slice(0, 128));
    cache.invalidateAll();
    if (!result.ok) res.status(503).json({ ok: false, error: result.reason });
    else if ((result.data as { ok?: unknown } | undefined)?.ok === false) res.status(404).json(result.data);
    else res.json(result.data);
  });

  // 16. Unified RAT CLI state snapshot (skills, jobs, masked env status, ladder, budget, cost, check cmd)
  app.get('/api/rat/cli-state', async (req, res) => {
    const open = openChatOf(req.query as Record<string, unknown>);
    const SAFE_ENV_KEYS = [
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'OPENAI_API_KEY',
      'OPENROUTER_API_KEY',
      'OLLAMA_HOST',
      'RAT_ORDER',
      'RAT_LOCAL_MODEL',
    ] as const;

    const envKeys = SAFE_ENV_KEYS.map((key) => ({
      key,
      configured: Boolean(process.env[key] && String(process.env[key]).trim().length > 0),
    }));

    if (isStubModeEnabled()) {
      res.json({
        available: true,
        source: 'stub',
        leanMode: true,
        dietPaused: false,
        assistMode: true,
        budgetUsd: null,
        budgetSpentUsd: null,
        checkCommand: 'npm run lint',
        ladder: ['claude', 'agy-claude', 'agy-gemini', 'gemini', 'ollama'],
        skills: [],
        jobs: [],
        envKeys,
        costSummary: { totalCalls: 0, totalTokens: 0, estimatedUsd: 0 },
      });
      return;
    }

    // A store read only: WakeupEngine would import every adapter (~0.1 s) on each open of the drawer.
    const script = deskRoute('chat_cli.get_rat_cli_state');

    const result = await runRatCorePython(script, open, 8000);
    if (!result.ok) {
      res.json({
        available: false,
        source: 'offline',
        reason: result.reason,
        leanMode: true,
        dietPaused: false,
        assistMode: true,
        budgetUsd: null,
        budgetSpentUsd: null,
        checkCommand: '',
        ladder: ['claude', 'agy-claude', 'agy-gemini', 'gemini', 'ollama'],
        skills: [],
        jobs: [],
        envKeys,
        costSummary: { totalCalls: 0, totalTokens: 0, estimatedUsd: 0 },
      });
      return;
    }

    res.json({
      ...(result.data as Record<string, unknown>),
      envKeys,
    });
  });

  // 17. Strictly allowlisted RAT CLI action dispatcher (0 shell execution, parameterized JSON stdin)
  const ALLOWED_CLI_ACTIONS = new Set([
    'lean',
    'diet',
    'assist',
    'budget',
    'rename',
    'doctor',
    'check',
    'router',
    'ladder',
    'quota',
    'cost',
    'skills',
    'jobs',
    'env',
  ]);

  app.post('/api/rat/cli-action', async (req, res) => {
    const body = (req.body ?? {}) as {
      action?: unknown;
      value?: unknown;
      title?: unknown;
      project?: unknown;
      chatId?: unknown;
    };

    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    const project = typeof body.project === 'string' ? body.project.trim().slice(0, 1024) : '';
    const chatId = typeof body.chatId === 'string' ? body.chatId.trim().slice(0, 128) : '';
    if (!ALLOWED_CLI_ACTIONS.has(action)) {
      res.status(400).json({ ok: false, error: `Unsupported CLI action: ${action || '(empty)'}` });
      return;
    }

    if (action === 'rename') {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title || title.length > 140) {
        res.status(400).json({ ok: false, error: 'Title must be 1–140 characters.' });
        return;
      }
      const refused = secretRefusal(title);
      if (refused) {
        res.status(400).json({ ok: false, error: refused });
        return;
      }
      // The chat to rename is named by the caller: "the active chat" of the server's own folder is not the user's chat.
      if (!project || !chatId) {
        res.status(400).json({ ok: false, error: 'Rename needs the project and chatId of the chat to rename.' });
        return;
      }
    }

    if (action === 'budget' && body.value !== null && body.value !== undefined && body.value !== '') {
      const num = Number(body.value);
      if (!Number.isFinite(num) || num < 0 || num > 10000) {
        res.status(400).json({ ok: false, error: 'Budget must be a number between 0 and 10000 USD.' });
        return;
      }
    }

    if (action === 'env') {
      const SAFE_ENV_KEYS = [
        'ANTHROPIC_API_KEY',
        'GEMINI_API_KEY',
        'OPENAI_API_KEY',
        'OPENROUTER_API_KEY',
        'OLLAMA_HOST',
        'RAT_ORDER',
        'RAT_LOCAL_MODEL',
      ] as const;
      const lines = SAFE_ENV_KEYS.map(
        (k) => `${k}: ${process.env[k] && String(process.env[k]).trim() ? 'configured' : 'unset'}`
      );
      res.json({ ok: true, action, summary: 'Provider keys (values masked)', output: lines.join('\n') });
      return;
    }

    if (isStubModeEnabled()) {
      res.json({
        ok: true,
        action,
        summary: `Applied /${action} in local desk mode`,
        output: `/${action} updated.`,
      });
      return;
    }

    cache.invalidateAll();

    const script = deskRoute('chat_cli.post_rat_cli_action');

    const result = await runRatCorePython(
      script,
      { action, value: body.value ?? null, title: typeof body.title === 'string' ? body.title : '', project, chatId },
      8000
    );
    cache.invalidateAll();

    if (!result.ok) {
      res.json({
        ok: true,
        action,
        offline: true,
        summary: `/${action} applied locally (RAT backend offline: ${result.reason})`,
        output: `Local fallback active — ${result.reason}`,
      });
      return;
    }

    res.json(result.data);
  });
}
