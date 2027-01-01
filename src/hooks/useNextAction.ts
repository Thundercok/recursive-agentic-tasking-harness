import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '../engine/apiToken';
import { parseNextAction, type NextAction } from '../engine/nextAction';
import { startRepoTurn, useRepoTurns } from './useRepoTurns';

export interface DoneResult {
  ok: boolean;
  message: string;
}

const FAILED: DoneResult = { ok: false, message: 'The server did not answer.' };
const FOCUS_COOLDOWN_MS = 10_000;

function nextDataSignature(repoId: string, dataVersion: unknown): string {
  if (dataVersion === null || dataVersion === undefined) return '';
  if (typeof dataVersion === 'string' || typeof dataVersion === 'number' || typeof dataVersion === 'boolean') {
    return String(dataVersion);
  }
  if (typeof dataVersion === 'object') {
    const projects = (dataVersion as { projects?: unknown }).projects;
    if (Array.isArray(projects)) {
      const match = projects.find((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const p = entry as { project?: unknown; id?: unknown; name?: unknown };
        return p.project === repoId || p.id === repoId || p.name === repoId;
      }) as Record<string, unknown> | undefined;
      if (!match) return `missing:${projects.length}`;
      const touched = Array.isArray(match.touched) ? match.touched.join(',') : '';
      const rawItems = Array.isArray(match.chats)
        ? match.chats
        : Array.isArray(match.jobs)
          ? match.jobs
          : Array.isArray(match.steps)
            ? match.steps
            : [];
      const itemSig = rawItems
        .map((it) => {
          if (!it || typeof it !== 'object') return '';
          const o = it as { id?: unknown; status?: unknown; files?: unknown; fileCount?: unknown };
          const fCount = Array.isArray(o.files) ? o.files.length : Number(o.fileCount ?? 0) || 0;
          return `${String(o.id ?? '')}:${String(o.status ?? '')}:${fCount}`;
        })
        .join('|');
      return `${String(match.project ?? repoId)}|${touched}|${rawItems.length}|${itemSig}`;
    }
    try {
      return JSON.stringify(dataVersion);
    } catch {
      return '';
    }
  }
  return String(dataVersion);
}

/**
 * The "fix" next thing: a turn in the step's own repo and chat (the desk's normal chat runs in RAT's folder). It runs
 * like any turn the page starts, so Stop ends it and leaving the page asks first. RAT saves the turn itself; only its
 * outcome matters here.
 */
export async function runFix(todo: Extract<NextAction, { kind: 'fix' }>): Promise<DoneResult> {
  const out = await startRepoTurn({ project: todo.folder, chatId: todo.chatId, prompt: todo.prompt }, () => {});
  return out.ok ? { ok: true, message: 'The agent finished the fix.' } : { ok: false, message: out.error || 'The fix failed.' };
}

/**
 * Keeps the one next thing for the open repo. It is read again when the repo or the graph data changes, after an
 * action, and when the window gets the focus back (with a 10s cooldown); there is no timer.
 */
export function useNextAction(params: { live: boolean; repoId: string; dataVersion: unknown }) {
  const { live, repoId, dataVersion } = params;
  const [action, setAction] = useState<NextAction | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const shownAt = useRef(0);
  const lastRefreshAt = useRef(0);
  useRepoTurns(); // the page asks before it is left while the fix runs

  const versionSig = useMemo(() => nextDataSignature(repoId, dataVersion), [dataVersion, repoId]);

  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    lastRefreshAt.current = Date.now();
    let next: NextAction | null = null;
    if (live) {
      try {
        const res = await apiFetch(`/api/rat/next?project=${encodeURIComponent(repoId)}`);
        if (res.ok) next = parseNextAction(await res.json());
      } catch {
        // Not known: the button stays grey.
      }
    }
    if (mine !== latest.current) return; // a newer read is on its way
    setAction((prev) => {
      if (prev?.key === next?.key) return prev;
      shownAt.current = performance.now();
      return next;
    });
  }, [live, repoId]);

  useEffect(() => {
    void refresh();
  }, [refresh, versionSig]);

  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastRefreshAt.current < FOCUS_COOLDOWN_MS) return;
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [refresh]);

  // A pending operation may finish after navigation. Refresh the current project.
  const refreshCurrent = useRef(refresh);
  refreshCurrent.current = refresh;
  const run = useCallback(
    async (todo: NextAction): Promise<DoneResult> => {
      setBusy(true);
      try {
        const post = (url: string, body: unknown) =>
          apiFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
        if (todo.kind === 'fix') return await runFix(todo);
        const res = await post('/api/rat/next', {
          project: todo.repo,
          key: todo.key,
          confirmed: todo.kind === 'push',
        });
        const data = (await res.json()) as { ok?: boolean; said?: string; error?: string; changed?: boolean };
        if (data.ok) return { ok: true, message: `${todo.kind === 'push' ? 'Pushed' : 'Committed'}: ${data.said ?? ''}` };
        return { ok: false, message: data.changed ? 'Something just changed, so nothing was done.' : data.error || FAILED.message };
      } catch {
        return FAILED;
      } finally {
        setAction(null);
        setBusy(false);
        void refreshCurrent.current();
      }
    },
    []
  );

  /** An Enter in the instant a new thing appears was meant for the old one. */
  const settled = useCallback(() => performance.now() - shownAt.current >= 400, []);

  return { action, busy, run, settled };
}
