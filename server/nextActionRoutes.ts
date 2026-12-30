import type { Express } from 'express';
import type { createRatCoreExecutors } from './ratCoreExecutors.ts';
import { getRatReadCache } from './ratReadCache.ts';

const LOAD = [
  'import json, sys',
  'from rat.config import load_config',
  'from rat.desk_next import as_json, do_next, find_next',
  'from rat.store import WorkspaceStore',
  'inp = json.loads(sys.stdin.read() or "{}")',
  'store = WorkspaceStore(load_config())',
  'state = store.load_state()',
];

const NEXT_TTL_MS = 2500;

/**
 * The dock's "next thing" button. Which thing it is, and whether it may still be done, is decided in
 * rat/desk_next.py with the terminal's own rules; nothing here chooses.
 */
export function registerNextActionRoutes(
  app: Express,
  executors: Pick<ReturnType<typeof createRatCoreExecutors>, 'runRatCorePython'>
): void {
  const { runRatCorePython } = executors;
  const cache = getRatReadCache(executors);

  app.get('/api/rat/next', async (req, res) => {
    const repo = typeof req.query.project === 'string' ? req.query.project.trim().slice(0, 1024) : '';
    const script = [
      ...LOAD,
      'found = find_next(store, state, str(inp.get("repo") or ""), only_open=True)',
      'print(json.dumps({"available": True, "action": as_json(store, found)}, ensure_ascii=False))',
    ].join('\n');
    const payload = await cache.getOrLoad(
      `next:${repo}`,
      NEXT_TTL_MS,
      async () => {
        const result = await runRatCorePython(script, { repo }, 15000);
        return result.ok ? result.data : { available: false, reason: result.reason, action: null };
      },
      (data) => Boolean((data as { available?: boolean } | null)?.available)
    );
    res.json(payload);
  });

  // Commits or pushes. `key` names what the button showed; the server reads the state again and refuses a stale one.
  app.post('/api/rat/next', async (req, res) => {
    const body = (req.body ?? {}) as { project?: unknown; key?: unknown; confirmed?: unknown };
    const repo = typeof body.project === 'string' ? body.project.trim().slice(0, 1024) : '';
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    if (!repo || !/^[0-9a-f]{16}$/.test(key)) {
      res.status(400).json({ ok: false, error: 'project and key are required.' });
      return;
    }
    cache.invalidateAll();
    const script = [
      ...LOAD,
      'print(json.dumps(do_next(store, state, inp["repo"], inp["key"], confirmed=inp["confirmed"]), ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, { repo, key, confirmed: body.confirmed === true }, 100000);
    cache.invalidateAll();
    res.json(result.ok ? result.data : { ok: false, error: result.reason });
  });
}
