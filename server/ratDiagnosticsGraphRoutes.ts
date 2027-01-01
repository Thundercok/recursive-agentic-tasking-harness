import type { Express, Response } from 'express';
import { MODEL, localOllamaModel } from './env.ts';
import { getGeminiApiKey } from './gemini.ts';
import { deskRoute, type createRatCoreExecutors } from './ratCoreExecutors.ts';
import { getRatReadCache } from './ratReadCache.ts';

const BOARD_TTL_MS = 2000;
const LINE_TTL_MS = 2000;
const REPO_GRAPH_TTL_MS = 8000;

export function registerRatDiagnosticsGraphRoutes(
  app: Express,
  executors: ReturnType<typeof createRatCoreExecutors>
): void {
  const { runRatCorePython } = executors;
  const cache = getRatReadCache(executors);

  // A project's open chats, where each is in its turn, and which of them touch the same code.
  app.get('/api/rat/board', async (req, res) => {
    const project = typeof req.query.project === 'string' ? req.query.project.slice(0, 1024) : '';
    const archived = req.query.archived !== '0' && req.query.archived !== 'false';
    const script = deskRoute('graph.get_rat_board');
    const payload = await cache.getOrLoad(
      `board:${archived ? 1 : 0}:${project}`,
      BOARD_TTL_MS,
      async () => {
        const result = await runRatCorePython(script, { project, archived }, 8000);
        if (!result.ok) {
          return { available: false, reason: result.reason, project, sessions: [], couplings: [] };
        }
        return result.data as { available?: boolean };
      },
      (data) => Boolean(data?.available)
    );
    res.json(payload);
  });

  // Five-step process line across all repos RAT knows (grouped by main repo root, including worktrees).
  // Matches `LineData` in src/engine/line.ts.
  app.get('/api/rat/line', async (req, res) => {
    const archived = req.query.archived !== '0' && req.query.archived !== 'false';
    // How many repos' boards to send along, so that the first screen needs one request
    const boards = Math.max(0, Math.min(20, Number.parseInt(String(req.query.boards ?? '0'), 10) || 0));
    const script = deskRoute('graph.get_rat_line');
    const payload = await cache.getOrLoad(
      `line:${archived ? 1 : 0}:${boards}`,
      LINE_TTL_MS,
      async () => {
        const result = await runRatCorePython(script, { archived, boards }, 12000);
        if (!result.ok) {
          return { available: false, reason: result.reason, projects: [] };
        }
        return result.data as { available?: boolean };
      },
      (data) => Boolean(data?.available)
    );
    res.json(payload);
  });

  // Add a folder to the projects RAT knows, wherever it is.
  app.post('/api/rat/projects', async (req, res) => {
    const folder: unknown = req.body?.path;
    if (typeof folder !== 'string' || !folder.trim() || folder.length > 2000) {
      res.status(400).json({ ok: false, error: 'Give the path of a folder.' });
      return;
    }
    cache.invalidateAll();
    const script = deskRoute('graph.post_rat_projects');
    const result = await runRatCorePython(script, { path: folder }, 8000);
    cache.invalidateAll();
    if (!result.ok) {
      res.status(502).json({ ok: false, error: result.reason });
      return;
    }
    const added = result.data as { ok: boolean };
    res.status(added.ok ? 200 : 400).json(added);
  });

  // The project map: its parts and files; one file's inside; and, once per project, a plain line on what each part is for.
  // A read that failed is an error: the page keeps its map and tries again, and does not take it for a folder without files.
  const repoGraph = async (
    res: Response,
    route: 'graph.repo_graph' | 'graph.repo_graph_file' | 'graph.repo_graph_explain',
    input: Record<string, string>,
    timeoutMs: number,
    cacheKey?: string
  ) => {
    const script = deskRoute(route);

    if (cacheKey) {
      const outcome = await cache.getOrLoad(
        cacheKey,
        REPO_GRAPH_TTL_MS,
        async () => {
          const result = await runRatCorePython<Record<string, unknown>>(script, input, timeoutMs);
          return result.ok
            ? { status: 200, body: result.data, cacheable: Boolean(result.data?.available) }
            : { status: 502, body: { available: false, reason: result.reason }, cacheable: false };
        },
        (v) => v.cacheable
      );
      res.status(outcome.status).json(outcome.body);
      return;
    }

    const result = await runRatCorePython<Record<string, unknown>>(script, input, timeoutMs);
    if (result.ok) res.json(result.data);
    else res.status(502).json({ available: false, reason: result.reason });
  };
  const short = (v: unknown, max: number): string => (typeof v === 'string' && v.length <= max ? v : '');

  app.get('/api/rat/repo-graph', async (req, res) => {
    const project = short(req.query.project, 1024);
    const file = short(req.query.file, 1024);
    if (!project) {
      res.status(400).json({ available: false, reason: 'project is required.' });
      return;
    }
    await repoGraph(
      res,
      file ? 'graph.repo_graph_file' : 'graph.repo_graph',
      { project, file },
      15000,
      `repo-graph:${project}:${file}`
    );
  });

  app.post('/api/rat/repo-graph/explain', async (req, res) => {
    const body = (req.body ?? {}) as { project?: unknown; language?: unknown };
    const project = short(body.project, 1024);
    const language = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/.test(short(body.language, 24)) ? String(body.language) : 'en';
    if (!project) {
      res.status(400).json({ available: false, reason: 'project is required.' });
      return;
    }
    cache.invalidateAll();
    await repoGraph(res, 'graph.repo_graph_explain', { project, language }, 120000);
    cache.invalidateAll();
  });

  // Zero-token per-repository Project Map (subsystems, git commits, RAT + Claude chats).
  app.get('/api/rat/project-map', async (req, res) => {
    const project = typeof req.query.project === 'string' ? req.query.project.trim().slice(0, 1024) : '';
    const script = deskRoute('graph.get_rat_project_map');
    const result = await runRatCorePython(script, { project }, 10000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, subsystems: [] });
      return;
    }
    res.json(result.data);
  });

  // Zero-token capability-level dependency graph (real AST import edges + diff-tied chats).
  app.get('/api/rat/capability-graph', async (req, res) => {
    const project = typeof req.query.project === 'string' ? req.query.project.trim().slice(0, 1024) : '';
    const script = deskRoute('graph.get_rat_capability_graph');
    const result = await runRatCorePython(script, { project }, 10000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, nodes: [], edges: [] });
      return;
    }
    res.json(result.data);
  });

  // Opt-in cached AI brief for one subsystem (only runs when clicked; prefers local Ollama, then Gemini flash).
  app.post('/api/rat/project-map/brief', async (req, res) => {
    const body = (req.body ?? {}) as {
      project?: unknown;
      subsystemId?: unknown;
      label?: unknown;
      head?: unknown;
      commits?: unknown;
      chats?: unknown;
      sampleFiles?: unknown;
    };
    const project = typeof body.project === 'string' ? body.project.trim().slice(0, 200) : '';
    const subsystemId = typeof body.subsystemId === 'string' ? body.subsystemId.trim().slice(0, 120) : '';
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 120) : subsystemId;
    const head = typeof body.head === 'string' ? body.head.trim().slice(0, 40) : '';
    const commits = Array.isArray(body.commits) ? body.commits.slice(0, 6) : [];
    const chats = Array.isArray(body.chats) ? body.chats.slice(0, 8) : [];
    const sampleFiles = Array.isArray(body.sampleFiles) ? body.sampleFiles.slice(0, 8) : [];

    if (!project || !subsystemId) {
      res.status(400).json({ ok: false, error: 'project and subsystemId are required.' });
      return;
    }

    cache.invalidateAll();

    const prompt = [
      `Summarize the current state of subsystem "${label}" (${subsystemId}/) in repo "${project}" in 3-4 ultra-concise bullet lines (Done / Active or Open / Next step). Plain text only, no fluff.`,
      `Files: ${sampleFiles.join(', ') || 'n/a'}`,
      `Recent commits: ${JSON.stringify(commits)}`,
      `Recent chats: ${JSON.stringify(chats)}`,
    ].join('\n');

    let briefText = '';
    let engine = 'local';

    // 1. Try local Ollama first (0 cloud quota)
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch('http://127.0.0.1:11434/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: localOllamaModel(), prompt, stream: false, think: false }),
        signal: ctl.signal,
      });
      clearTimeout(t);
      if (r.ok) {
        const data = (await r.json()) as { response?: string };
        if (data.response?.trim()) {
          briefText = data.response.trim().slice(0, 1000);
          engine = 'ollama';
        }
      }
    } catch {
      // Ollama unavailable — fall through
    }

    // 2. Try Gemini flash if configured
    if (!briefText && getGeminiApiKey()) {
      try {
        const { getAiClient } = await import('./gemini.ts');
        const resp = await getAiClient().models.generateContent({ model: MODEL, contents: prompt });
        if (resp.text?.trim()) {
          briefText = resp.text.trim().slice(0, 1000);
          engine = MODEL;
        }
      } catch {
        // Fall back deterministically
      }
    }

    // 3. Deterministic 0-token fallback
    if (!briefText) {
      const latestCommit =
        commits[0] && typeof commits[0] === 'object'
          ? String((commits[0] as { subject?: unknown }).subject || '')
          : '';
      briefText = [
        `Done: ${latestCommit || `Tracks ${sampleFiles.length} key files under ${subsystemId}/.`}`,
        `Chats: ${chats.length} linked thread(s) across RAT & Claude.`,
        `Next: Open the latest thread or run a check to continue ${label}.`,
      ].join('\n');
    }

    const saveScript = deskRoute('graph.post_rat_project_map_brief_save');

    const savedRes = await runRatCorePython(
      saveScript,
      { project, subsystemId, brief: briefText, head },
      6000
    );
    cache.invalidateAll();
    const saved = savedRes.ok ? (savedRes.data as { updatedAt?: string }) : {};
    res.json({
      ok: true,
      engine,
      subsystemId,
      text: briefText,
      updatedAt: saved.updatedAt || new Date().toISOString(),
    });
  });

  // Opt-in Tier B Smart Chat Grouping: clusters chat titles into 3-6 feature/topic groups & caches on disk.
  app.post('/api/rat/project-map/group', async (req, res) => {
    const body = (req.body ?? {}) as {
      project?: unknown;
      head?: unknown;
      chats?: unknown;
    };
    const project = typeof body.project === 'string' ? body.project.trim().slice(0, 200) : '';
    const head = typeof body.head === 'string' ? body.head.trim().slice(0, 40) : '';
    const chats = Array.isArray(body.chats)
      ? body.chats
          .slice(0, 40)
          .map((c) => {
            const o = (c ?? {}) as Record<string, unknown>;
            return {
              id: String(o.id || '').slice(0, 80),
              title: String(o.title || '').slice(0, 90),
              source: String(o.source || 'rat').slice(0, 16),
            };
          })
          .filter((c) => c.id && c.title)
      : [];

    if (!project || chats.length === 0) {
      res.status(400).json({ ok: false, error: 'project and non-empty chats are required.' });
      return;
    }

    cache.invalidateAll();

    const prompt = [
      `Group these software project chats from "${project}" into 3 to 6 crisp, meaningful feature/workstream clusters so the owner immediately knows what they are working on.`,
      'Return ONLY JSON: {"groups":[{"name":"2-4 words","summary":"1 short line","chatIds":["..."]}]}.',
      `Chats: ${JSON.stringify(chats.map((c) => ({ id: c.id, title: c.title })))}`,
    ].join('\n');

    let groups: Array<{ name: string; summary: string; chatIds: string[] }> = [];
    let engine = 'local';

    // 1. Prefer local Ollama (0 cloud quota)
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 9000);
      const r = await fetch('http://127.0.0.1:11434/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: localOllamaModel(), prompt, stream: false, format: 'json', think: false }),
        signal: ctl.signal,
      });
      clearTimeout(t);
      if (r.ok) {
        const data = (await r.json()) as { response?: string };
        const parsed = data.response ? (JSON.parse(data.response) as { groups?: unknown[] }) : null;
        if (parsed && Array.isArray(parsed.groups)) {
          groups = parsed.groups
            .map((g) => {
              const o = (g ?? {}) as Record<string, unknown>;
              return {
                name: String(o.name || '').trim().slice(0, 48),
                summary: String(o.summary || '').trim().slice(0, 140),
                chatIds: Array.isArray(o.chatIds) ? o.chatIds.map(String).slice(0, 20) : [],
              };
            })
            .filter((g) => g.name && g.chatIds.length > 0)
            .slice(0, 6);
          if (groups.length > 0) engine = 'ollama';
        }
      }
    } catch {
      // Fall through to Gemini flash
    }

    // 2. Gemini flash if configured
    if (groups.length === 0 && getGeminiApiKey()) {
      try {
        const { getAiClient } = await import('./gemini.ts');
        const resp = await getAiClient().models.generateContent({
          model: MODEL,
          contents: prompt,
          config: { responseMimeType: 'application/json' },
        });
        const parsed = resp.text ? (JSON.parse(resp.text) as { groups?: unknown[] }) : null;
        if (parsed && Array.isArray(parsed.groups)) {
          groups = parsed.groups
            .map((g) => {
              const o = (g ?? {}) as Record<string, unknown>;
              return {
                name: String(o.name || '').trim().slice(0, 48),
                summary: String(o.summary || '').trim().slice(0, 140),
                chatIds: Array.isArray(o.chatIds) ? o.chatIds.map(String).slice(0, 20) : [],
              };
            })
            .filter((g) => g.name && g.chatIds.length > 0)
            .slice(0, 6);
          if (groups.length > 0) engine = MODEL;
        }
      } catch {
        // Fall back deterministically
      }
    }

    // 3. Deterministic 0-token fallback bucket by dominant keyword
    if (groups.length === 0) {
      const buckets = new Map<string, string[]>();
      for (const c of chats) {
        const low = c.title.toLowerCase();
        const label =
          /ui|css|canvas|graph|board|map|layout|button|drawer/.test(low)
            ? 'UI & Work Graph'
            : /test|check|pytest|verify|lint|red|fail/.test(low)
              ? 'Tests & Verification'
              : /quota|vital|token|cost|cache|limit/.test(low)
                ? 'Quota & Token Diet'
                : /doc|readme|spec|plan|brief|handoff/.test(low)
                  ? 'Docs & Planning'
                  : 'Core & Runtime';
        buckets.set(label, [...(buckets.get(label) ?? []), c.id]);
      }
      groups = Array.from(buckets.entries()).map(([name, chatIds]) => ({
        name,
        summary: `${chatIds.length} chat(s) matched by topic keyword.`,
        chatIds,
      }));
    }

    const saveScript = deskRoute('graph.post_rat_project_map_group_save');

    const savedRes = await runRatCorePython(saveScript, { project, groups, head }, 6000);
    cache.invalidateAll();
    const saved = savedRes.ok ? (savedRes.data as { groupsUpdatedAt?: string }) : {};
    res.json({
      ok: true,
      engine,
      groups,
      groupsUpdatedAt: saved.groupsUpdatedAt || new Date().toISOString(),
    });
  });
}
