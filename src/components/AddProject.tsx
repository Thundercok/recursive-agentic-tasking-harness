import { useState, type FormEvent } from 'react';
import { apiFetch } from '../engine/apiToken';
import { onApplePlatform } from '../engine/keyboardShortcuts';

/** Adds any folder on this computer to the project list. Without it, only folders beside RAT were ever listed. */
export function AddProject({ onAdded }: { onAdded: (project: string) => void }) {
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const close = () => {
    setOpen(false);
    setFolder('');
    setProblem('');
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!folder.trim() || busy) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/rat/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: folder }),
      });
      const data = (await res.json()) as { ok?: boolean; project?: string; error?: string };
      if (!res.ok || !data.ok || !data.project) {
        setProblem(data.error || 'That folder could not be added.');
        return;
      }
      close();
      onAdded(data.project);
    } catch {
      setProblem('RAT did not answer. Is it still running?');
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        data-testid="add-project-open"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-left text-[12.5px] text-[var(--muted)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink)] cursor-pointer"
      >
        <span aria-hidden="true">+</span> Add a project
      </button>
    );
  }
  return (
    <form onSubmit={add} data-testid="add-project-form" className="space-y-1.5 rounded-[8px] border border-[var(--border)] p-2">
      <input
        autoFocus
        type="text"
        value={folder}
        onChange={(e) => {
          setFolder(e.target.value);
          setProblem('');
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            close();
          }
        }}
        aria-label="Path of the project folder"
        placeholder="~/code/my-app"
        spellCheck={false}
        className="w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--ink-secondary)]"
      />
      <p role={problem ? 'alert' : undefined} className={`text-[11.5px] leading-snug ${problem ? 'text-[var(--accent)]' : 'text-[var(--muted)]'}`}>
        {problem || (onApplePlatform() ? 'Pick the folder in Finder and press ⌥⌘C to copy its path.' : 'The whole path of the folder.')}
      </p>
      <div className="flex justify-end gap-2 text-[12px]">
        <button type="button" onClick={close} className="px-1.5 py-0.5 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer">
          Cancel
        </button>
        <button
          type="submit"
          disabled={!folder.trim() || busy}
          className="rounded-[6px] bg-[var(--btn-primary)] px-2.5 py-0.5 font-medium text-[var(--btn-primary-ink)] hover:opacity-90 disabled:opacity-35 cursor-pointer"
        >
          {busy ? 'Adding…' : 'Add'}
        </button>
      </div>
    </form>
  );
}
