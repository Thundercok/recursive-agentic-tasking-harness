import fs from 'node:fs';
import type { Express } from 'express';
import { webStateFile } from './env.ts';
import { keepUnreadableCopy, type LocalStoreDeps } from './localStore.ts';
import {
  createEmptyDietLedger,
  mergeDietLedgers,
  type TokenDietEvent,
  type TokenDietLedger,
} from '../src/engine/tokenDiet.ts';

const DIET_STATS_FILE = webStateFile('.rat_diet_stats.json');

function writeJsonAtomic(filePath: string, data: unknown): void {
  const serialized = JSON.stringify(data, null, 2);
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmp, serialized, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

export function loadWebDietDisk(): TokenDietLedger {
  let text: string;
  try {
    text = fs.readFileSync(DIET_STATS_FILE, 'utf8');
  } catch {
    return createEmptyDietLedger();
  }
  try {
    const raw = JSON.parse(text) as Partial<TokenDietLedger>;
    return mergeDietLedgers(raw, null);
  } catch {
    keepUnreadableCopy(DIET_STATS_FILE, text, 'Token diet stats file');
    return createEmptyDietLedger();
  }
}

export function saveWebDietDisk(ledger: TokenDietLedger): void {
  try {
    writeJsonAtomic(DIET_STATS_FILE, ledger);
  } catch {
    // Ignore write failure on read-only environments
  }
}

export function isWebDietPaused(): boolean {
  return loadWebDietDisk().diet_paused;
}

export function recordWebDietSavings(delta: {
  dedupSavedTokens?: number;
  sliceSavedTokens?: number;
  logSavedTokens?: number;
  cacheReadTokens?: number;
  baselineInputTokens?: number;
  events?: TokenDietEvent[];
}): TokenDietLedger {
  const cur = loadWebDietDisk();
  const next = mergeDietLedgers(cur, {
    dedup_saved_tokens: delta.dedupSavedTokens ?? 0,
    slice_saved_tokens: delta.sliceSavedTokens ?? 0,
    log_compress_saved_tokens: delta.logSavedTokens ?? 0,
    cache_read_tokens: delta.cacheReadTokens ?? 0,
    baseline_input_tokens: delta.baselineInputTokens ?? 0,
    recent_events: delta.events ?? [],
    diet_paused: cur.diet_paused,
  });
  saveWebDietDisk(next);
  return next;
}

export async function readMergedDietStatus(deps: LocalStoreDeps): Promise<TokenDietLedger> {
  const webLedger = loadWebDietDisk();
  if (!deps.hasRatCore) {
    return webLedger;
  }

  const script = [
    'import json',
    'from rat.config import load_config',
    'from rat.store import WorkspaceStore',
    'st = WorkspaceStore(load_config()).load_state()',
    'ds = st.diet_stats if isinstance(st.diet_stats, dict) else {}',
    'evs = st.diet_events if isinstance(st.diet_events, list) else []',
    'print(json.dumps({',
    '  "lean_saved_tokens": int(ds.get("lean_saved_tokens") or 0),',
    '  "cache_read_tokens": int(ds.get("cache_read_tokens") or 0),',
    '  "dedup_saved_tokens": int(ds.get("dedup_saved_tokens") or 0),',
    '  "slice_saved_tokens": int(ds.get("slice_saved_tokens") or 0),',
    '  "radar_saved_tokens": int(ds.get("radar_saved_tokens") or 0),',
    '  "log_compress_saved_tokens": int(ds.get("log_compress_saved_tokens") or 0),',
    '  "local_intercept_saved_tokens": int(ds.get("local_intercept_saved_tokens") or 0),',
    '  "handoff_saved_tokens": int(ds.get("handoff_saved_tokens") or 0),',
    '  "baseline_input_tokens": int(ds.get("baseline_input_tokens") or 0),',
    '  "diet_paused": bool(getattr(st, "diet_paused", False)),',
    '  "recent_events": evs[-20:],',
    '}, ensure_ascii=False))',
  ].join('\n');

  const coreRes = await deps.runRatCorePython<Partial<TokenDietLedger>>(script, {}, 3500);
  if (!coreRes.ok || !coreRes.data) {
    return webLedger;
  }
  const merged = mergeDietLedgers(webLedger, coreRes.data);
  // Respect web pause flag if explicitly toggled, or core pause flag
  merged.diet_paused = Boolean(webLedger.diet_paused || coreRes.data.diet_paused);
  return merged;
}

export function registerDietRoutes(app: Express, deps: LocalStoreDeps): void {
  app.get('/api/diet/status', async (_req, res) => {
    try {
      const ledger = await readMergedDietStatus(deps);
      res.json({ ok: true, ...ledger });
    } catch (err) {
      console.error('Failed to read token diet status:', err);
      res.status(500).json({ ok: false, error: 'Failed to read token diet status.' });
    }
  });

  app.post('/api/diet/settings', async (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        dietPaused?: unknown;
        resetStats?: unknown;
      };
      for (const key of ['dietPaused', 'resetStats'] as const) {
        if (body[key] !== undefined && typeof body[key] !== 'boolean') {
          res.status(400).json({ ok: false, error: `${key} must be true or false.` });
          return;
        }
      }
      const cur = loadWebDietDisk();
      let next = cur;

      if (body.resetStats === true) {
        next = createEmptyDietLedger();
        next.diet_paused = cur.diet_paused;
      }
      if (typeof body.dietPaused === 'boolean') {
        next = { ...next, diet_paused: body.dietPaused };
      }
      // A change the user asked for must not look accepted when it could not be written.
      try {
        writeJsonAtomic(DIET_STATS_FILE, next);
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: `Token diet setting was not saved to ${DIET_STATS_FILE}: ${err instanceof Error ? err.message : String(err)}`,
        });
        return;
      }

      if (deps.hasRatCore) {
        const pyScript = [
          'import json, sys',
          'from rat.config import load_config',
          'from rat.store import WorkspaceStore',
          'payload = json.loads(sys.stdin.read() or "{}")',
          'store = WorkspaceStore(load_config())',
          'st = store.load_state()',
          'if payload.get("resetStats") is True:',
          '    store.reset_diet_stats(st)',
          'if isinstance(payload.get("dietPaused"), bool):',
          '    st.diet_paused = payload["dietPaused"]',
          '    store.save_state(st)',
          'print(json.dumps({"ok": True}))',
        ].join('\n');
        await deps.runRatCorePython(
          pyScript,
          {
            resetStats: body.resetStats === true,
            dietPaused: typeof body.dietPaused === 'boolean' ? body.dietPaused : undefined,
          },
          3500
        );
      }

      const merged = await readMergedDietStatus(deps);
      res.json({ ok: true, ...merged });
    } catch (err) {
      console.error('Failed to update token diet settings:', err);
      res.status(500).json({ ok: false, error: 'Failed to update token diet settings.' });
    }
  });
}
