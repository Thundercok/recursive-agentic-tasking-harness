import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../engine/apiToken';
import { parseNextAction, type NextAction } from '../engine/nextAction';

export interface DoneResult {
  ok: boolean;
  message: string;
}

const FAILED: DoneResult = { ok: false, message: 'Không gọi được server.' };

/** Reads the last SSE frame of a turn. The turn itself is saved by RAT, so only its outcome matters here. */
async function turnOutcome(res: Response): Promise<DoneResult> {
  const frames = (await res.text()).split('\n\n').filter((f) => /^event: (result|error)/m.test(f));
  const last = frames.at(-1);
  const line = last?.split('\n').find((l) => l.startsWith('data:'));
  if (!line) return { ok: false, message: 'Lượt sửa dừng mà không có kết quả.' };
  const data = JSON.parse(line.slice(5)) as { ok?: boolean; error?: string };
  return data.ok === false
    ? { ok: false, message: data.error || 'Lượt sửa bị lỗi.' }
    : { ok: true, message: 'Agent đã sửa xong lượt này.' };
}

/**
 * Keeps the one next thing for the open repo. It is read again when the repo or the graph data changes, after an
 * action, and when the window gets the focus back (a commit made in the terminal); there is no timer.
 */
export function useNextAction(params: { live: boolean; repoId: string; dataVersion: unknown }) {
  const { live, repoId, dataVersion } = params;
  const [action, setAction] = useState<NextAction | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const shownAt = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++latest.current;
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
  }, [refresh, dataVersion]);

  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [refresh]);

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
        if (todo.kind === 'fix') {
          // /api/rat/turn runs in the step's own repo and chat; the desk's normal chat runs in RAT's folder
          const res = await post('/api/rat/turn', { project: todo.folder, chatId: todo.chatId, prompt: todo.prompt });
          return res.ok ? await turnOutcome(res) : { ok: false, message: `Không gửi được (${res.status}).` };
        }
        const res = await post('/api/rat/next', {
          project: todo.repo,
          key: todo.key,
          confirmed: todo.kind === 'push',
        });
        const data = (await res.json()) as { ok?: boolean; said?: string; error?: string; changed?: boolean };
        if (data.ok) return { ok: true, message: `${todo.kind === 'push' ? 'Đã push' : 'Đã commit'}: ${data.said ?? ''}` };
        return { ok: false, message: data.changed ? 'Có gì đó vừa thay đổi nên chưa làm gì cả.' : data.error || FAILED.message };
      } catch {
        return FAILED;
      } finally {
        setBusy(false);
        void refresh();
      }
    },
    [refresh]
  );

  /** An Enter in the instant a new thing appears was meant for the old one. */
  const settled = useCallback(() => performance.now() - shownAt.current >= 400, []);

  return { action, busy, run, settled };
}
