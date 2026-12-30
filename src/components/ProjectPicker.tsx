import { useState, type FormEvent } from 'react';
import { apiFetch } from '../engine/apiToken';
import { ESCAPE_PRIORITY } from '../engine/escapeStack';
import { onApplePlatform } from '../engine/keyboardShortcuts';
import type { LineProject } from '../engine/line';
import { formatShortAge } from '../engine/workGraph';
import { useEscapeLayer } from '../hooks/useEscapeLayer';

const SHOWN = 6;

interface ProjectPickerProps {
  /** Folders RAT found that are not on the user's list, the one worked in last first. */
  found: readonly LineProject[];
  onPicked: (project: string) => void;
  /** Left out while there is no project to go back to. */
  onCancel?: () => void;
  /** Optional shortcut to preview the interactive stub workspace (Chats, Files, Inbox). */
  onPreviewSample?: () => void;
}

/** The first thing a new user sees, and what "Add a project" opens: which folder do you want to work in? */
export function ProjectPicker({ found, onPicked, onCancel, onPreviewSample }: ProjectPickerProps) {
  const [all, setAll] = useState(false);
  const [folder, setFolder] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  useEscapeLayer(Boolean(onCancel), ESCAPE_PRIORITY.projectPicker, () => onCancel?.());
  const now = Date.now() / 1000;
  const rows = all ? found : found.slice(0, SHOWN);

  const pick = async (path: string) => {
    if (!path.trim() || busy) return;
    setBusy(path);
    setProblem('');
    try {
      const res = await apiFetch('/api/rat/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      });
      const data = (await res.json()) as { ok?: boolean; project?: string; error?: string };
      if (data.ok && data.project) onPicked(data.project);
      else setProblem(data.error || 'That folder could not be added.');
    } catch {
      setProblem('RAT did not answer. Is it still running?');
    } finally {
      setBusy('');
    }
  };

  return (
    <div
      data-testid="project-picker"
      onPointerDown={(e) => e.stopPropagation()}
      className="absolute inset-0 z-40 flex cursor-default overflow-y-auto bg-[var(--bg)] px-4 py-10"
    >
      <section aria-label="Pick a project" className="m-auto w-full max-w-[460px]">
        <div className="flex items-start justify-between gap-4">
          <h2 className="font-editorial text-[24px] leading-tight tracking-[-0.01em] text-[var(--ink)]">
            Which project do you want to work on?
          </h2>
          {onCancel && (
            <button type="button" data-compact="true" aria-label="Close" onClick={onCancel} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] text-[18px] leading-none text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer">
              ×
            </button>
          )}
        </div>
        {rows.length > 0 && (
          <div className="mt-5 space-y-2">
            {rows.map((p) => (
              <button
                key={p.path}
                type="button"
                title={p.path}
                disabled={busy !== ''}
                data-testid={`pick-project-${p.project}`}
                onClick={() => void pick(p.path ?? '')}
                className="flex w-full items-baseline justify-between gap-3 rounded-[8px] border border-[var(--border)] px-3.5 py-2.5 text-left hover:border-[var(--ink-secondary)] cursor-pointer disabled:cursor-default"
              >
                <span className="min-w-0 truncate text-[14px] font-medium text-[var(--ink)]">{p.project}</span>
                <span className="shrink-0 text-[12.5px] text-[var(--muted)]">
                  {busy === p.path ? 'Opening…' : p.touched ? `${formatShortAge((now - p.touched) / 60)} ago` : ''}
                </span>
              </button>
            ))}
            {!all && found.length > SHOWN && (
              <button type="button" onClick={() => setAll(true)} className="text-[12.5px] text-[var(--muted)] hover:text-[var(--ink)] hover:underline cursor-pointer">
                Show all {found.length}
              </button>
            )}
          </div>
        )}
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void pick(folder);
          }}
          className="mt-6"
        >
          <label htmlFor="project-folder" className="text-[12.5px] text-[var(--ink-secondary)]">
            {found.length > 0 ? 'Or any other folder' : 'The folder of your project'}
          </label>
          <div className="mt-1.5 flex gap-2">
            <input
              id="project-folder"
              type="text"
              value={folder}
              spellCheck={false}
              placeholder="~/code/my-app"
              onChange={(e) => {
                setFolder(e.target.value);
                setProblem('');
              }}
              className="min-w-0 flex-1 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[14px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--ink-secondary)]"
            />
            <button
              type="submit"
              disabled={!folder.trim() || busy !== ''}
              className="shrink-0 rounded-[8px] bg-[var(--btn-primary)] px-3.5 text-[12.5px] font-medium text-[var(--btn-primary-ink)] enabled:hover:opacity-90 disabled:bg-[var(--bg-subtle)] disabled:text-[var(--muted)] cursor-pointer"
            >
              Open
            </button>
          </div>
          <p role={problem ? 'alert' : undefined} className={`mt-1.5 text-[12.5px] ${problem ? 'text-[var(--danger)]' : 'text-[var(--muted)]'}`}>
            {problem || (onApplePlatform() ? 'In Finder, ⌥⌘C copies the path of a folder.' : 'The whole path of the folder.')}
          </p>
        </form>
        {onPreviewSample && (
          <div className="mt-6 border-t border-[var(--border)]/70 pt-4">
            <button
              type="button"
              data-testid="picker-preview-sample-btn"
              onClick={onPreviewSample}
              className="text-[12.5px] text-[var(--accent)] hover:underline cursor-pointer"
            >
              Or explore the interactive sample workspace (Chats · Files · Inbox) →
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
