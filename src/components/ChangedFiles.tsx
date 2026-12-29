import { useMemo, useState } from 'react';
import { apiFetch } from '../engine/apiToken';
import { splitUnifiedDiffByFile } from '../engine/diffView';
import { ExpandableFileDiffs } from './ExpandableFileDiffs';

interface ChangedFilesProps {
  id: string;
  diff: string;
  /** Given for a chat's last turn: that is the one that can be undone. */
  undo?: { project: string; chatId: string; onDone: () => void };
}

type UndoState = 'idle' | 'asking' | 'busy' | 'done';

/** Under a reply: the files it changed, what changed in them, and the way back. */
export function ChangedFiles({ id, diff, undo }: ChangedFilesProps) {
  const files = useMemo(() => splitUnifiedDiffByFile(diff, 'Changes'), [diff]);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<UndoState>('idle');
  const [problem, setProblem] = useState('');
  const added = files.reduce((n, f) => n + f.additions, 0);
  const removed = files.reduce((n, f) => n + f.deletions, 0);
  const what = files.length === 1 ? files[0].path : `${files.length} files`;

  const run = async () => {
    if (!undo) return;
    setState('busy');
    setProblem('');
    try {
      const res = await apiFetch('/api/rat/chat/undo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: undo.project, chatId: undo.chatId }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string };
      if (!data.ok) throw new Error(data.message || 'Undo did not work.');
      setState('done');
      undo.onDone();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Undo did not work.');
      setState('idle');
    }
  };

  const link = 'hover:underline cursor-pointer whitespace-nowrap';
  return (
    <div data-testid="changed-files" className="mt-1 border-t border-[var(--border)]/70 pt-1.5 text-[12.5px]">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 items-baseline gap-1.5 text-left text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
        >
          <span aria-hidden="true" className="text-[var(--muted)]">{open ? '▾' : '▸'}</span>
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {state === 'done' ? 'Undone: ' : 'Changed '}
            <span className={state === 'done' ? 'line-through' : 'font-medium text-[var(--ink)]'}>{what}</span>
          </span>
          <span className="shrink-0 tabular-nums">
            {added > 0 && <span className="text-[var(--ok)]">+{added}</span>}{' '}
            {removed > 0 && <span className="text-[var(--danger)]">−{removed}</span>}
          </span>
        </button>
        {undo && state === 'idle' && (
          <button type="button" data-testid="undo-turn" onClick={() => setState('asking')} className={`${link} text-[var(--muted)] hover:text-[var(--ink)]`}>
            Undo
          </button>
        )}
        {undo && (state === 'asking' || state === 'busy') && (
          <span className="flex items-center gap-2.5">
            <span className="text-[var(--ink-secondary)]">Put {files.length === 1 ? 'it' : 'them'} back as before?</span>
            <button type="button" data-testid="undo-turn-yes" disabled={state === 'busy'} onClick={() => void run()} className={`${link} font-medium text-[var(--accent)]`}>
              {state === 'busy' ? 'Undoing…' : 'Yes, undo'}
            </button>
            <button type="button" disabled={state === 'busy'} onClick={() => setState('idle')} className={`${link} text-[var(--muted)]`}>
              No
            </button>
          </span>
        )}
      </div>
      {problem && <p role="alert" className="mt-1 text-[12px] text-[var(--danger)]">{problem}</p>}
      {open && (
        <div className="mt-2">
          <ExpandableFileDiffs nodeId={id} files={[]} diff={diff} autoExpandFirst />
        </div>
      )}
    </div>
  );
}
