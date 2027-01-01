import type { Express } from 'express';
import { deskRoute, type createRatCoreExecutors } from './ratCoreExecutors.ts';
import { getRatReadCache } from './ratReadCache.ts';

const AGENTS_TTL_MS = 1500;

export function registerRatAgentRoutes(
  app: Express,
  executors: ReturnType<typeof createRatCoreExecutors>
): void {
  const { runRatCorePython } = executors;
  const cache = getRatReadCache(executors);

  app.get('/api/rat/agents', async (req, res) => {
    const project = typeof req.query.project === 'string' ? req.query.project.slice(0, 1024) : '';
    const chatId = typeof req.query.chatId === 'string' ? req.query.chatId.slice(0, 128) : '';
    if (!project) {
      res.status(400).json({ available: false, reason: 'project is required.', agents: [] });
      return;
    }
    const payload = await cache.getOrLoad(
      `agents:${project}:${chatId}`,
      AGENTS_TTL_MS,
      async () => {
        const result = await runRatCorePython(deskRoute('agents.get_rat_agents'), { project, chatId }, 8000);
        if (!result.ok) return { available: false, reason: result.reason, agents: [] };
        return result.data as { available?: boolean };
      },
      (data) => Boolean(data?.available)
    );
    res.json(payload);
  });

  app.post('/api/rat/agents/rename', async (req, res) => {
    cache.invalidateAll();
    const result = await runRatCorePython(deskRoute('agents.post_rat_agents_rename'), req.body ?? {}, 6000);
    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    res.json(result.data);
  });

  app.post('/api/rat/agents/stop', async (req, res) => {
    cache.invalidateAll();
    const result = await runRatCorePython(deskRoute('agents.post_rat_agents_stop'), req.body ?? {}, 8000);
    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    res.json(result.data);
  });

  app.post('/api/rat/agents/redirect', async (req, res) => {
    cache.invalidateAll();
    const result = await runRatCorePython(deskRoute('agents.post_rat_agents_redirect'), req.body ?? {}, 8000);
    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    res.json(result.data);
  });
}
