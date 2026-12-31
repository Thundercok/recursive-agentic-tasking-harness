import type { Express } from 'express';
import { ALLOWED_RAT_CORE_AGENTS } from './env.ts';
import { secretRefusal } from './secretGuard.ts';
import { deskRoute, type createRatCoreExecutors, type PythonRunnerConfig } from './ratCoreExecutors.ts';
import { defaultTreeRunnerManager, type TreeRunnerManager } from './treeRunnerManager.ts';
import { CHAT_VIEW_KEYS, getRatReadCache, invalidateAround } from './ratReadCache.ts';

export const TREE_ID_RE = /^[a-f0-9]{4,32}$/;
export const NODE_ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;

const VALID_DECISIONS = new Set(['approve', 'decline']);
const VALID_GATE_KINDS = new Set(['budget', 'quota', 'question']);
const VALID_PATCH_STATUSES = new Set(['waiting', 'skipped']);

const MAX_GOAL_CHARS = 4000;
const MAX_CHECK_CHARS = 500;
const MAX_NOTE_CHARS = 4000;

export function registerRatCoreTreeRoutes(
  app: Express,
  pythonRunner: PythonRunnerConfig | null,
  executors: ReturnType<typeof createRatCoreExecutors>,
  runnerManager: TreeRunnerManager = defaultTreeRunnerManager
): void {
  const { runRatCorePython } = executors;
  const cache = getRatReadCache(executors);
  const pyBin = pythonRunner?.bin || process.env.RAT_PYTHON_BIN?.trim() || 'python3';

  function startTreeBackgroundResume(treeId: string, builder: string | null) {
    return runnerManager.startResume(treeId, {
      pyBin,
      script: deskRoute('tree.resume_run'),
      stdinPayload: { id: treeId, builder },
      // The run edits files and chats for minutes after the 202: drop what the Desk read before it ended.
      onExit: () => cache.invalidateAll(),
    });
  }

  // 1. Resume a saved /tree run in the background (non-blocking 202 Accepted)
  app.post('/api/rat-core/trees/:id/resume', async (req, res) => {
    const id = String(req.params.id || '');
    if (!TREE_ID_RE.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid tree id.' });
      return;
    }
    invalidateAround(cache, res);

    const body = (req.body ?? {}) as { builder?: unknown };
    let builder: string | null = null;
    if (typeof body.builder === 'string' && body.builder.trim()) {
      const clean = body.builder.trim().toLowerCase();
      if (clean !== 'auto') {
        if (!ALLOWED_RAT_CORE_AGENTS.has(clean)) {
          res.status(400).json({ ok: false, error: `Unknown builder "${body.builder}".` });
          return;
        }
        builder = clean;
      }
    }

    if (runnerManager.isRunning(id)) {
      res.status(409).json({ ok: false, error: `Tree "${id}" is already running.` });
      return;
    }

    // Verify tree exists and mark it running atomically before spawning background execution
    const prepareScript = deskRoute('tree.post_rat_core_trees_by_id_resume_prepare');

    const prep = await runRatCorePython<{
      ok: boolean;
      missing?: boolean;
      busy?: boolean;
      noFolder?: boolean;
      error?: string;
      tree?: unknown;
      events?: unknown[];
    }>(prepareScript, { id, builder }, 8000);

    if (!prep.ok) {
      res.status(503).json({ ok: false, error: prep.reason });
      return;
    }
    if (prep.data.missing) {
      res.status(404).json({ ok: false, error: prep.data.error || 'Tree not found.' });
      return;
    }
    if (prep.data.noFolder) {
      res.status(400).json({ ok: false, error: prep.data.error || 'This tree has no folder to work in.' });
      return;
    }
    if (prep.data.busy) {
      res.status(409).json({ ok: false, error: prep.data.error || `Tree "${id}" is already running.` });
      return;
    }

    const started = startTreeBackgroundResume(id, builder);
    if (!started.ok) {
      res.status(started.statusCode).json({ ok: false, error: started.error });
      return;
    }

    res.status(202).json({
      ok: true,
      started: true,
      treeId: id,
      webManagedRunning: true,
      tree: prep.data.tree,
      events: prep.data.events,
    });
  });

  // 2. Pause or cancel a running /tree run
  app.post('/api/rat-core/trees/:id/cancel', async (req, res) => {
    const id = String(req.params.id || '');
    if (!TREE_ID_RE.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid tree id.' });
      return;
    }
    invalidateAround(cache, res, CHAT_VIEW_KEYS);

    const body = (req.body ?? {}) as { mode?: unknown };
    const mode = body.mode === 'cancel' ? 'cancelled' : 'paused';
    const stoppedProcess = runnerManager.cancelTree(id);

    const script = deskRoute('tree.post_rat_core_trees_by_id_cancel');

    const result = await runRatCorePython<{
      ok: boolean;
      missing?: boolean;
      pending?: boolean;
      error?: string;
      tree?: unknown;
      events?: unknown[];
    }>(script, { id, targetStatus: mode }, 8000);

    if (!result.ok) {
      res.status(503).json({ ok: false, stoppedProcess, error: result.reason });
      return;
    }
    if (result.data.missing) {
      res.status(404).json({ ok: false, stoppedProcess, error: result.data.error || 'Tree not found.' });
      return;
    }

    // pending: a run in another process took the request but has not reached a point where it can stop yet.
    res.status(result.data.pending ? 202 : 200).json({
      ok: true,
      stoppedProcess,
      pending: Boolean(result.data.pending),
      webManagedRunning: false,
      tree: result.data.tree,
      events: result.data.events,
    });
  });

  // 3. Structured zero-typing decision for a needs_you gate (approve / decline)
  app.post('/api/rat-core/trees/:id/decide', async (req, res) => {
    const id = String(req.params.id || '');
    if (!TREE_ID_RE.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid tree id.' });
      return;
    }
    invalidateAround(cache, res, CHAT_VIEW_KEYS);

    const body = (req.body ?? {}) as {
      decision?: unknown;
      kind?: unknown;
      nodeId?: unknown;
      note?: unknown;
      resume?: unknown;
    };

    const decision = typeof body.decision === 'string' ? body.decision.trim().toLowerCase() : '';
    if (!VALID_DECISIONS.has(decision)) {
      res.status(400).json({ ok: false, error: 'Decision must be "approve" or "decline".' });
      return;
    }

    const rawKind = typeof body.kind === 'string' && body.kind.trim() ? body.kind.trim().toLowerCase() : 'question';
    if (!VALID_GATE_KINDS.has(rawKind)) {
      res.status(400).json({ ok: false, error: 'Kind must be "budget", "quota", or "question".' });
      return;
    }

    const rawNodeId = typeof body.nodeId === 'string' ? body.nodeId.trim() : '';
    if (rawNodeId && !NODE_ID_RE.test(rawNodeId)) {
      res.status(400).json({ ok: false, error: 'Invalid node id.' });
      return;
    }

    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length > MAX_NOTE_CHARS) {
      res.status(400).json({ ok: false, error: `Note exceeds ${MAX_NOTE_CHARS} characters.` });
      return;
    }
    if (note) {
      const secretErr = secretRefusal(note);
      if (secretErr) {
        res.status(400).json({ ok: false, error: secretErr });
        return;
      }
    }

    const shouldResume = decision === 'approve' && body.resume !== false;

    const script = deskRoute('tree.post_rat_core_trees_by_id_decide');

    const result = await runRatCorePython<{
      ok: boolean;
      missing?: boolean;
      error?: string;
      tree?: unknown;
      events?: unknown[];
    }>(script, { id, decision, kind: rawKind, nodeId: rawNodeId, note, shouldResume }, 8000);

    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    if (result.data.missing) {
      res.status(404).json({ ok: false, error: result.data.error || 'Tree not found.' });
      return;
    }
    if ((result.data as { busy?: boolean }).busy) {
      res.status(409).json({ ok: false, error: result.data.error || `Tree "${id}" is running in another process.` });
      return;
    }

    if (decision === 'decline') {
      runnerManager.cancelTree(id);
    }

    let resumed = false;
    if (shouldResume && !runnerManager.isRunning(id)) {
      const startRes = startTreeBackgroundResume(id, null);
      resumed = startRes.ok;
    }

    res.json({
      ok: true,
      resumed,
      webManagedRunning: runnerManager.isRunning(id),
      tree: result.data.tree,
      events: result.data.events,
    });
  });

  // 4. Patch a single node (retry, override lane, edit goal/check, or skip)
  app.patch('/api/rat-core/trees/:id/nodes/:nodeId', async (req, res) => {
    const id = String(req.params.id || '');
    const nodeId = String(req.params.nodeId || '');
    if (!TREE_ID_RE.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid tree id.' });
      return;
    }
    if (!NODE_ID_RE.test(nodeId)) {
      res.status(400).json({ ok: false, error: 'Invalid node id.' });
      return;
    }

    if (runnerManager.isRunning(id)) {
      res.status(409).json({ ok: false, error: 'Pause the run before modifying or retrying a step.' });
      return;
    }

    const body = (req.body ?? {}) as {
      goal?: unknown;
      check?: unknown;
      lane?: unknown;
      status?: unknown;
      retry?: unknown;
      resume?: unknown;
    };

    const patch: {
      goal?: string;
      check?: string;
      lane?: string;
      status?: string;
      retry?: boolean;
    } = {};

    if (body.goal !== undefined) {
      if (typeof body.goal !== 'string' || !body.goal.trim()) {
        res.status(400).json({ ok: false, error: 'Goal must be a non-empty string.' });
        return;
      }
      const cleanGoal = body.goal.trim();
      if (cleanGoal.length > MAX_GOAL_CHARS) {
        res.status(400).json({ ok: false, error: `Goal exceeds ${MAX_GOAL_CHARS} characters.` });
        return;
      }
      const secretErr = secretRefusal(cleanGoal);
      if (secretErr) {
        res.status(400).json({ ok: false, error: secretErr });
        return;
      }
      patch.goal = cleanGoal;
    }

    if (body.check !== undefined) {
      if (typeof body.check !== 'string') {
        res.status(400).json({ ok: false, error: 'Check must be a string.' });
        return;
      }
      const cleanCheck = body.check.trim();
      if (cleanCheck.length > MAX_CHECK_CHARS) {
        res.status(400).json({ ok: false, error: `Check exceeds ${MAX_CHECK_CHARS} characters.` });
        return;
      }
      patch.check = cleanCheck;
    }

    if (body.lane !== undefined) {
      if (typeof body.lane !== 'string') {
        res.status(400).json({ ok: false, error: 'Lane must be a string.' });
        return;
      }
      const cleanLane = body.lane.trim().toLowerCase();
      if (cleanLane && cleanLane !== 'auto' && !ALLOWED_RAT_CORE_AGENTS.has(cleanLane)) {
        res.status(400).json({ ok: false, error: `Unknown lane "${body.lane}".` });
        return;
      }
      patch.lane = cleanLane === 'auto' ? '' : cleanLane;
    }

    if (body.status !== undefined) {
      if (typeof body.status !== 'string' || !VALID_PATCH_STATUSES.has(body.status.trim().toLowerCase())) {
        res.status(400).json({ ok: false, error: 'Status must be "waiting" or "skipped".' });
        return;
      }
      patch.status = body.status.trim().toLowerCase();
    }

    if (body.retry === true) {
      patch.retry = true;
      patch.status = 'waiting';
    }

    if (Object.keys(patch).length === 0) {
      res.status(400).json({ ok: false, error: 'No valid node changes provided.' });
      return;
    }

    const shouldResume = body.resume === true;

    const script = deskRoute('tree.patch_rat_core_trees_by_id_nodes_by_nodeid');

    const result = await runRatCorePython<{
      ok: boolean;
      missing?: boolean;
      missingNode?: boolean;
      busy?: boolean;
      error?: string;
      tree?: unknown;
      events?: unknown[];
    }>(script, { id, nodeId, patch, shouldResume }, 8000);

    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    if (result.data.busy) {
      res.status(409).json({ ok: false, error: result.data.error || 'Pause the run before modifying or retrying a step.' });
      return;
    }
    if (result.data.missing || result.data.missingNode) {
      res.status(404).json({ ok: false, error: result.data.error || 'Not found.' });
      return;
    }

    let resumed = false;
    if (shouldResume) {
      const builder = patch.lane && patch.lane.length > 0 ? patch.lane : null;
      const startRes = startTreeBackgroundResume(id, builder);
      resumed = startRes.ok;
    }

    res.json({
      ok: true,
      resumed,
      webManagedRunning: runnerManager.isRunning(id),
      tree: result.data.tree,
      events: result.data.events,
    });
  });
}
