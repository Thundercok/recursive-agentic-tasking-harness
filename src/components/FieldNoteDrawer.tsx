import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, X } from 'lucide-react';
import { apiFetch } from '../engine/apiToken';
import {
  buildFieldNote,
  buildWikiBreadcrumbs,
  fieldNoteKey,
  saysOnce,
  type FieldNoteCommit,
  type FieldNoteLink,
  type FieldNoteOutlineItem,
  type FieldNoteTarget,
} from '../engine/fieldNotes';
import { useProjectRepoGraph } from '../engine/useProjectRepoGraph';
import type { WorkNode } from '../engine/workGraph';

interface FromFiles {
  readmeIntro?: string;
  docstring?: string;
  outline?: FieldNoteOutlineItem[];
  commits?: FieldNoteCommit[];
}

export interface FieldNoteDrawerProps {
  target: FieldNoteTarget;
  repoLabel: string;
  /** All of the project's chats, those of other apps too. */
  chats: ReadonlyArray<{ node: WorkNode; pastKey?: string }>;
  version: unknown;
  liveAvailable: boolean;
  /** One step back or forward in what was read; missing when there is none. */
  onBack?: () => void;
  onForward?: () => void;
  onNavigate: (target: FieldNoteTarget) => void;
  onClose: () => void;
  onOpenChat: (chatId: string, pastKey?: string) => void;
  onPreviewFile: (filePath: string) => void;
}

const STATUS_DOT: Record<WorkNode['status'], string> = {
  running: 'var(--ink)',
  queued: 'var(--ink)',
  needs_you: 'var(--accent)',
  red: 'var(--danger)',
  done: 'var(--ok)',
  proven: 'var(--ok)',
  pinned: 'var(--accent)',
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5 border-t border-[var(--border)] pt-3">
      <h3 className="text-[11px] text-[var(--muted)]">{title}</h3>
      {children}
    </section>
  );
}

function Chips({ title, links, onNavigate }: { title: string; links: readonly FieldNoteLink[]; onNavigate: (t: FieldNoteTarget) => void }) {
  if (links.length === 0) return null;
  return (
    <Section title={title}>
      <div className="flex flex-wrap gap-1.5">
        {links.slice(0, 24).map((l) => (
          <button
            key={fieldNoteKey(l.target)}
            type="button"
            onClick={() => onNavigate(l.target)}
            className="rounded-[6px] border border-[var(--border)] px-2 py-0.5 text-[12.5px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
          >
            {l.label}
            {l.count !== undefined && <span className="ml-1.5 text-[11px] tabular-nums text-[var(--muted)]">{l.count}</span>}
          </button>
        ))}
        {links.length > 24 && <span className="py-0.5 text-[11px] text-[var(--muted)]">+{links.length - 24}</span>}
      </div>
    </Section>
  );
}

/** Beside the map: what a part or a file says about itself, and a way from one to the next. */
export function FieldNoteDrawer({ target, repoLabel, chats, version, liveAvailable, onBack, onForward, onNavigate, onClose, onOpenChat, onPreviewFile }: FieldNoteDrawerProps) {
  const graph = useProjectRepoGraph({ project: target.repoId, version, chats, liveAvailable });
  const [read, setRead] = useState<{ key: string; data: FromFiles } | null>(null);
  const [openItem, setOpenItem] = useState<string | null>(null);
  const key = fieldNoteKey(target);

  useEffect(() => {
    setOpenItem(null);
    if (!liveAvailable) return;
    let gone = false;
    const query = new URLSearchParams({ project: target.repoId, kind: target.kind, path: target.filePath ?? '', partId: target.partId ?? '' });
    void apiFetch(`/api/rat/field-note?${query}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: FromFiles | null) => {
        if (!gone && data) setRead({ key, data });
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [key, liveAvailable, target]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A file opened from here lies on top, and closes first
      if (e.key !== 'Escape' || document.querySelector('[aria-label^="Artifact viewer"]')) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const note = useMemo(() => buildFieldNote(target, repoLabel, graph, chats.map((c) => c.node)), [chats, graph, repoLabel, target]);
  const files = read?.key === key ? read.data : null;
  const crumbs = buildWikiBreadcrumbs(target, repoLabel);
  const about = saysOnce([note.about, files?.docstring, files?.readmeIntro]);
  const step = 'flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] disabled:opacity-30 cursor-pointer disabled:cursor-default';

  return (
    <aside
      data-testid="field-note-drawer"
      aria-label={`About ${note.title}`}
      className="fixed top-[60px] right-4 bottom-[164px] z-[45] flex w-[min(400px,calc(100vw-32px))] flex-col overflow-hidden rounded-[12px] border border-[var(--border)] bg-[var(--bg)] text-[12.5px] shadow-[0_14px_38px_rgba(0,0,0,0.25)]"
    >
      <header className="flex items-center gap-1 border-b border-[var(--border)] px-2.5 py-2">
        <button type="button" data-testid="field-note-back" disabled={!onBack} onClick={onBack} aria-label="Back" title="Back" className={step}>
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <button type="button" data-testid="field-note-forward" disabled={!onForward} onClick={onForward} aria-label="Forward" title="Forward" className={step}>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
        <nav aria-label="Where this is" className="ml-1 flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-[11px] text-[var(--muted)]">
          {crumbs.slice(0, -1).map((c) => (
            <span key={c.label} className="flex min-w-0 items-center gap-1">
              <button type="button" onClick={() => onNavigate(c.target)} title={c.label} className="truncate hover:text-[var(--ink)] cursor-pointer">
                {c.label}
              </button>
              <span aria-hidden="true">›</span>
            </span>
          ))}
        </nav>
        <button type="button" data-testid="field-note-close" onClick={onClose} aria-label="Close" title="Close (Esc)" className={step}>
          <X className="h-3.5 w-3.5" />
        </button>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3.5 [scrollbar-width:thin]">
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-editorial min-w-0 text-[19px] leading-tight text-[var(--ink)] [overflow-wrap:anywhere]">{note.title}</h2>
            {target.filePath && (
              <button type="button" onClick={() => onPreviewFile(target.filePath!)} className="shrink-0 text-[12.5px] text-[var(--accent)] hover:underline cursor-pointer">
                Open file
              </button>
            )}
          </div>
          {about.map((text) => (
            <p key={text} className="mt-1.5 leading-relaxed text-[var(--ink-secondary)]">
              {text}
            </p>
          ))}
          {about.length === 0 && (files || !liveAvailable) && <p className="mt-1.5 text-[var(--muted)]">It says nothing about itself: no README and no comment at the top.</p>}
        </div>

        {files?.outline && files.outline.length > 0 && (
          <Section title="What is in it">
            {files.outline.map((item) => (
              <div key={item.id} data-testid="field-note-outline-item">
                <button type="button" aria-expanded={openItem === item.id} onClick={() => setOpenItem((cur) => (cur === item.id ? null : item.id))} className="flex w-full items-start gap-1.5 rounded-[6px] py-0.5 text-left hover:bg-[var(--bg-hover)] cursor-pointer">
                  {openItem === item.id ? <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--muted)]" /> : <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />}
                  <span className="min-w-0 flex-1">
                    <span className="text-[var(--ink)] [overflow-wrap:anywhere]">{item.name}</span>
                    {item.doc && <span className="block text-[var(--muted)]">{item.doc}</span>}
                  </span>
                  <span className="shrink-0 pr-1 text-[11px] tabular-nums text-[var(--muted)]">line {item.line}</span>
                </button>
                {openItem === item.id && item.snippet && <pre className="my-1 overflow-x-auto rounded-[6px] bg-[var(--bg-subtle)] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[var(--ink-secondary)]">{item.snippet}</pre>}
              </div>
            ))}
          </Section>
        )}

        <Chips title="Parts, by number of files" links={note.parts} onNavigate={onNavigate} />
        {note.files.length > 0 && (
          <Section title="Changed last">
            {note.files.map((f) => (
              <button key={fieldNoteKey(f.target)} type="button" onClick={() => onNavigate(f.target)} className="block w-full rounded-[6px] py-0.5 text-left hover:bg-[var(--bg-hover)] cursor-pointer">
                <span className="text-[var(--ink)]">{f.label}</span>
                {f.about && <span className="block text-[var(--muted)]">{f.about}</span>}
              </button>
            ))}
          </Section>
        )}
        <Chips title={target.kind === 'file' ? 'Imports' : 'Uses'} links={note.uses} onNavigate={onNavigate} />
        <Chips title={target.kind === 'file' ? 'Imported by' : 'Used by'} links={note.usedBy} onNavigate={onNavigate} />

        {note.chats.length > 0 && (
          <Section title="Chats that changed it">
            {note.chats.map((c) => (
              <button key={c.id} type="button" onClick={() => onOpenChat(c.id, chats.find((o) => o.node.id === c.id)?.pastKey)} className="flex w-full items-center gap-2 rounded-[6px] py-0.5 text-left hover:bg-[var(--bg-hover)] cursor-pointer">
                <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: STATUS_DOT[c.status] }} />
                <span className="truncate text-[var(--ink)]" title={c.title}>
                  {c.title}
                </span>
              </button>
            ))}
          </Section>
        )}

        {files?.commits && files.commits.length > 0 && (
          <Section title="Last commits">
            {files.commits.map((c) => (
              <div key={c.hash}>
                <div className="text-[var(--ink-secondary)] [overflow-wrap:anywhere]">{c.subject}</div>
                <div className="text-[11px] tabular-nums text-[var(--muted)]">
                  {c.hash} · {c.when}
                </div>
              </div>
            ))}
          </Section>
        )}
      </div>
    </aside>
  );
}
