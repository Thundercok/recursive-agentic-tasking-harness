import type { Express } from 'express';
import { ALLOWED_RAT_CORE_AGENTS, MODEL, SAFE_TASK_ID_RE } from './env.ts';
import { getGeminiApiKey } from './gemini.ts';
import { createEmptyDietLedger, mergeDietLedgers, type TokenDietLedger } from '../src/engine/tokenDiet.ts';
import { buildStubCoreStatus, isStubModeEnabled } from './stubMode.ts';
import { deskRoute, type createRatCoreExecutors } from './ratCoreExecutors.ts';
import { defaultTreeRunnerManager } from './treeRunnerManager.ts';
import { getRatReadCache } from './ratReadCache.ts';
import { openChatOf } from './openChat.ts';

/** What a quota sync changes: the turns left (vitals) and the status drawer, whose route reads the quotas. */
export const VITALS_SYNC_KEYS = ['rat-vitals', 'rat-core-status'] as const;

const STATUS_TTL_MS = 2500;
const VITALS_TTL_MS = 4000;

export function registerRatDiagnosticsStatusRoutes(
  app: Express,
  executors: ReturnType<typeof createRatCoreExecutors>
): void {
  const { runRatCorePython } = executors;
  const cache = getRatReadCache(executors);

  // 1. Probe rat runtimes, quotas, 5-signal chat health & token diet savings
  app.get('/api/rat-core/status', async (req, res) => {
    if (isStubModeEnabled()) {
      res.json(buildStubCoreStatus(createEmptyDietLedger()));
      return;
    }
    // The chat whose health the drawer shows: the one the user has open, named as /rename names it.
    const { project, chatId } = openChatOf(req.query as Record<string, unknown>);

    const script = deskRoute('status.get_rat_core_status');

    const payload = await cache.getOrLoad(
      `rat-core-status:${project}:${chatId}`,
      STATUS_TTL_MS,
      async () => {
        const result = await runRatCorePython(script, { project, chatId }, 8000);
        const hasGeminiApi = Boolean(getGeminiApiKey());

        if (!result.ok) {
          if (hasGeminiApi) {
            // Gemini stands in, but say why the local lanes are gone.
            return {
              cacheable: false,
              body: {
                available: true,
                reason: `Local rat unavailable: ${result.reason}`,
                auto_triage: false,
                local_model: MODEL,
                credits: null,
                lean_mode: true,
                assist_mode: true,
                chat_health: null,
                diet_savings: createEmptyDietLedger(),
                route: {
                  agent: 'gemini',
                  reason: `Server Gemini API (${MODEL}); local rat unavailable: ${result.reason}`,
                  triaged_local: false,
                },
                runtimes: [
                  {
                    name: 'gemini',
                    available: true,
                    healthy: true,
                    note: `Gemini API (${MODEL})`,
                    d7_rem: null,
                    h5_rem: null,
                    quota_source: 'api',
                    quota_age_seconds: null,
                    eta_seconds: null,
                  },
                ],
              },
            };
          }
          return {
            cacheable: false,
            body: {
              available: false,
              reason: result.reason,
              diet_savings: createEmptyDietLedger(),
              runtimes: [],
              route: null,
            },
          };
        }

        const data = result.data as {
          available?: boolean;
          diet_savings?: Partial<TokenDietLedger> | null;
          route?: { agent?: string; reason?: string; triaged_local?: boolean } | null;
          runtimes?: Array<{
            name: string;
            available: boolean;
            healthy: boolean;
            note: string;
            d7_rem: number | null;
            h5_rem: number | null;
            quota_source: string;
            quota_age_seconds: number | null;
            eta_seconds?: number | null;
          }>;
          [key: string]: unknown;
        };

        // The desk keeps no diet ledger of its own; only rat's, normalized to the full shape.
        const ratDiet = mergeDietLedgers(createEmptyDietLedger(), data.diet_savings);
        ratDiet.diet_paused = Boolean(data.diet_savings?.diet_paused);
        data.diet_savings = ratDiet;

        if (hasGeminiApi && Array.isArray(data.runtimes)) {
          const existingGemini = data.runtimes.find((r) => r.name === 'gemini');
          if (existingGemini && !existingGemini.available) {
            existingGemini.available = true;
            existingGemini.healthy = true;
            existingGemini.note = `Gemini API (${MODEL})`;
            existingGemini.quota_source = 'api';
          } else if (!existingGemini) {
            data.runtimes.push({
              name: 'gemini',
              available: true,
              healthy: true,
              note: `Gemini API (${MODEL})`,
              d7_rem: null,
              h5_rem: null,
              quota_source: 'api',
              quota_age_seconds: null,
              eta_seconds: null,
            });
          }

          const routedRuntime = data.route?.agent
            ? data.runtimes.find((r) => r.name === data.route?.agent)
            : null;
          if (!data.route || !routedRuntime?.available) {
            data.route = {
              agent: 'gemini',
              reason: `Server Gemini API (${MODEL})`,
              triaged_local: false,
            };
          }
        }

        return { cacheable: true, body: data };
      },
      (v) => v.cacheable
    );

    res.json(payload.body);
  });

  // 1b. Live model catalog from rat.models
  app.get('/api/rat-core/models', async (req, res) => {
    const rawAgent =
      typeof req.query.agent === 'string' && req.query.agent.trim()
        ? req.query.agent.trim().toLowerCase()
        : 'agy-claude';
    // An unknown agent used to get agy-claude's list back, labelled agy-claude.
    // `all`: the picker's list, every agent's models in one go.
    if (rawAgent !== 'all' && !ALLOWED_RAT_CORE_AGENTS.has(rawAgent)) {
      res.status(400).json({
        ok: false,
        available: true,
        agent: rawAgent,
        models: [],
        error: `Unknown agent "${rawAgent}". Known agents: ${[...ALLOWED_RAT_CORE_AGENTS].join(', ')}.`,
      });
      return;
    }
    const agent = rawAgent;

    const script = deskRoute('status.get_rat_core_models');

    const result = await runRatCorePython(script, { agent }, 6000);
    if (!result.ok) {
      res.json({ ok: false, available: false, agent, models: [], reason: result.reason });
      return;
    }
    res.json(result.data);
  });

  // 3. Read recent append-only runlog.jsonl entries
  app.get('/api/rat-core/history', async (req, res) => {
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(80, Math.floor(rawLimit))) : 25;
    const script = deskRoute('status.get_rat_core_history');

    const result = await runRatCorePython(script, { limit }, 6000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, entries: [] });
      return;
    }
    res.json(result.data);
  });

  // 4. Strictly confined raw log & diff preview (only inside cfg.raw_dir)
  app.get('/api/rat-core/raw', async (req, res) => {
    const taskId = typeof req.query.taskId === 'string' ? req.query.taskId.trim() : '';
    if (!taskId || !SAFE_TASK_ID_RE.test(taskId) || taskId.includes('..')) {
      res.status(400).json({ ok: false, error: 'Invalid taskId.' });
      return;
    }
    const script = deskRoute('status.get_rat_core_raw');

    const result = await runRatCorePython(script, { taskId }, 6000);
    if (!result.ok) {
      res.json({ ok: false, error: result.reason });
      return;
    }
    const data = result.data as { ok?: boolean; error?: unknown; unreadable?: unknown };
    if (data.ok === false && data.unreadable === true) {
      res.status(500).json({ ok: false, error: data.error });
      return;
    }
    if (data.ok === false && data.error === 'Raw log not found') {
      res.status(404).json({ ...data, error: `Raw log not found for task "${taskId}" (it may have been pruned).` });
      return;
    }
    res.json(result.data);
  });

  // 5. /tree runs, read-only: the list, and one tree with its ordered event log after a seq (poll while it runs)
  app.get('/api/rat-core/trees', async (_req, res) => {
    const script = deskRoute('status.get_rat_core_trees');
    const result = await runRatCorePython(script, {}, 6000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, trees: [] });
      return;
    }
    res.json(result.data);
  });

  app.get('/api/rat-core/trees/:id', async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^[a-f0-9]{4,32}$/.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid tree id.' });
      return;
    }
    const rawAfter = Number(req.query.after);
    const after = Number.isFinite(rawAfter) && rawAfter > 0 ? Math.floor(rawAfter) : 0;
    const script = deskRoute('status.get_rat_core_trees_by_id');
    const result = await runRatCorePython(script, { id, after }, 6000);
    if (!result.ok) {
      res.status(500).json({ ok: false, error: result.reason });
      return;
    }
    const data = result.data as { ok: boolean; missing?: boolean; webManagedRunning?: boolean };
    if (data.ok && !data.missing) {
      data.webManagedRunning = defaultTreeRunnerManager.isRunning(id);
    }
    res.status(data.missing ? 404 : 200).json(data);
  });

  // Turns left per usage limit, with the refill time (rat/turns_left.py). 0 tokens.
  app.get('/api/rat/vitals', async (_req, res) => {
    const script = deskRoute('status.get_rat_vitals');
    const payload = await cache.getOrLoad(
      'rat-vitals',
      VITALS_TTL_MS,
      async () => {
        const result = await runRatCorePython(script, {}, 6000);
        if (!result.ok) {
          return { available: false, reason: result.reason, usage: [] };
        }
        return result.data as { available?: boolean; usage?: unknown[] };
      },
      (data) => Boolean(data?.available)
    );
    res.json(payload);
  });

  // Live quota sync for both Antigravity (`agy -p /usage`) and Claude (`claude -p ok`), returning fresh turns left.
  // Its own process, not a Desk worker: the slower probe may take 30 s, over what a worker is held for (20 s).
  // It changes the saved quotas only, so it drops the reads that show them (vitals, and status with its route) once,
  // when it is done, and the line, boards and chats stay cached.
  app.post('/api/rat/vitals/sync', async (_req, res) => {
    const script = deskRoute('status.post_rat_vitals_sync');
    const result = await runRatCorePython(script, {}, 40000);
    cache.invalidate(VITALS_SYNC_KEYS);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, usage: [] });
      return;
    }
    res.json(result.data);
  });
}
