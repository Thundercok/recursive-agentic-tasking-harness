import { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  Columns2,
  Download,
  Eye,
  FilePlus2,
  PencilLine,
  Search,
  Trash2,
} from 'lucide-react';
import type { SmartNote } from '../types';
import {
  formatNoteDateLabel,
  noteExportFileName,
  noteMatchesQuery,
  newNoteProblem,
  sortNotes,
  type NoteSortOption,
} from '../engine/noteSorting';
import { MarkdownPreview } from './MarkdownPreview';

type NoteEditorMode = 'write' | 'split' | 'preview';

interface NotesWorkspaceProps {
  notes: SmartNote[];
  onCreateNote: (title: string, content: string, tags: string[]) => void;
  onUpdateNote: (id: string, title: string, content: string) => void;
  onDeleteNote: (id: string) => void;
}

const EDITOR_MODES: Array<{
  id: NoteEditorMode;
  label: string;
  title: string;
  renderIcon: () => React.ReactNode;
}> = [
  {
    id: 'write',
    label: 'Write',
    title: 'Editor only',
    renderIcon: () => <PencilLine className="h-3 w-3" />,
  },
  {
    id: 'split',
    label: 'Split',
    title: 'Side-by-side Markdown editor and live preview',
    renderIcon: () => <Columns2 className="h-3 w-3" />,
  },
  {
    id: 'preview',
    label: 'Preview',
    title: 'Rendered Markdown only',
    renderIcon: () => <Eye className="h-3 w-3" />,
  },
];

export function NotesWorkspace({
  notes,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
}: NotesWorkspaceProps) {
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<NoteSortOption>('updatedAt');
  const [activeId, setActiveId] = useState<string | null>(notes[0]?.id ?? null);
  const [creating, setCreating] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editorMode, setEditorMode] = useState<NoteEditorMode>('split');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [formProblem, setFormProblem] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const matching = notes.filter((n) => noteMatchesQuery(n, search));
    return sortNotes(matching, sortBy);
  }, [notes, search, sortBy]);

  const activeNote =
    filtered.find((n) => n.id === activeId) ??
    notes.find((n) => n.id === activeId) ??
    filtered[0] ??
    null;

  function handleExportMarkdown(note: SmartNote) {
    const header = `# ${note.title}\n\n${
      note.sourceDocName
        ? `> Source: ${note.sourceDocName}${note.sourcePage ? ` · p.${note.sourcePage}` : ''}\n\n`
        : ''
    }`;
    const blob = new Blob([header + note.content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = noteExportFileName(note.title);
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleSaveNew(e: React.FormEvent) {
    e.preventDefault();
    const problem = newNoteProblem(draftTitle, draftContent);
    setFormProblem(problem);
    if (problem) return;
    const tags = draftTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    onCreateNote(draftTitle.trim(), draftContent.trim(), tags.length ? tags : ['Notes']);
    setDraftTitle('');
    setDraftContent('');
    setDraftTags('');
    setCreating(false);
    // Show the note just saved: it is the newest, so drop the old selection and a filter that may hide it.
    setActiveId(null);
    setSearch('');
  }

  const modeSwitcher = (
    <div
      role="group"
      aria-label="Markdown view mode"
      data-testid="notes-mode-switcher"
      className="rat-nav-track inline-flex items-center gap-0.5 p-0.5 text-[11.5px]"
    >
      {EDITOR_MODES.map((m) => {
        const active = editorMode === m.id;
        return (
          <button
            key={m.id}
            type="button"
            title={m.title}
            aria-pressed={active}
            data-testid={`notes-mode-${m.id}`}
            onClick={() => setEditorMode(m.id)}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 transition-colors ${
              active
                ? 'bg-[var(--sticker)] font-medium text-[var(--ink)] shadow-xs'
                : 'text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            {m.renderIcon()}
            <span>{m.label}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="grid gap-5 md:grid-cols-[232px_minmax(0,1fr)]">
      {/* Note List Column */}
      <div className="flex flex-col gap-2.5 border-b border-[var(--border)] pb-4 md:border-b-0 md:border-r md:pb-0 md:pr-4">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter notes…"
              aria-label="Filter notes"
              className="w-full rounded-lg border border-[var(--border-ink)] bg-[var(--bg-elevated)]/55 py-1.5 pl-8 pr-3 text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)] focus:bg-[var(--sticker)]"
            />
          </div>
          <button
            type="button"
            onClick={() => setCreating(true)}
            aria-label="Create new note"
            title="New note"
            className="rat-hand-btn rat-hand-btn-primary h-8 w-8 shrink-0 p-0"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Sort Order Dropdown: Last Updated vs Date Created */}
        <div className="flex items-center gap-1.5">
          <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" aria-hidden="true" />
          <label htmlFor="notes-sort-select" className="sr-only">
            Sort notes by
          </label>
          <select
            id="notes-sort-select"
            data-testid="notes-sort-select"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as NoteSortOption)}
            aria-label="Sort notes by"
            className="w-full cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--sticker)] px-2.5 py-1 text-[11.5px] text-[var(--ink)] outline-none focus:border-[var(--accent)]"
          >
            <option value="updatedAt">Last Updated</option>
            <option value="createdAt">Date Created</option>
          </select>
        </div>

        <div className="max-h-[420px] space-y-1 overflow-y-auto pr-0.5" data-testid="notes-list">
          {filtered.length === 0 ? (
            <p className="py-6 text-center text-[12px] text-[var(--muted)]">
              No matching notes.
            </p>
          ) : (
            filtered.map((note) => {
              const selected = !creating && activeNote?.id === note.id;
              return (
                <button
                  key={note.id}
                  type="button"
                  onClick={() => {
                    setCreating(false);
                    setConfirmDeleteId(null);
                    setActiveId(note.id);
                  }}
                  className={`w-full rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
                    selected
                      ? 'border-[var(--border-ink)] bg-[var(--accent-subtle)]/75'
                      : 'border-transparent hover:bg-[var(--bg-elevated)]/65'
                  }`}
                >
                  <div className="truncate text-[12.5px] font-medium text-[var(--ink)]">
                    {note.title}
                  </div>
                  <div className="mt-0.5 truncate font-mono-tabular text-[11px] text-[var(--muted)]">
                    {note.sourceDocName
                      ? `${note.sourceDocName}${note.sourcePage ? ` · p.${note.sourcePage}` : ''}`
                      : note.tags.join(' · ')}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Editor + Live Split-Pane Markdown Preview */}
      <div className="min-w-0">
        {creating ? (
          <form onSubmit={handleSaveNew} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-[16px] font-semibold text-[var(--ink)]">New Note</h2>
              {modeSwitcher}
            </div>
            <div>
              <label htmlFor="new-note-title" className="block text-[11.5px] font-medium text-[var(--muted)]">
                Title
              </label>
              <input
                id="new-note-title"
                type="text"
                required
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="e.g. Architecture notes or verification checklist"
                className="mt-1 w-full rounded-xl border border-[var(--border-ink)] bg-[var(--sticker)] px-3.5 py-1.5 text-[13px] text-[var(--ink)] outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div>
              <label htmlFor="new-note-content" className="block text-[11.5px] font-medium text-[var(--muted)]">
                Content (Markdown)
              </label>
              <div
                data-testid={editorMode === 'split' ? 'notes-split-pane' : undefined}
                className={`mt-1 grid gap-3 ${editorMode === 'split' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'}`}
              >
                {editorMode !== 'preview' && (
                  <textarea
                    id="new-note-content"
                    rows={8}
                    required
                    value={draftContent}
                    onChange={(e) => setDraftContent(e.target.value)}
                    placeholder="# Summary&#10;- Key **decision**&#10;- Command `/rat status`"
                    className="min-h-[200px] w-full resize-y rounded-2xl border border-[var(--border-ink)] bg-[var(--bg-code)] p-3 font-mono-tabular text-[12.5px] leading-relaxed text-[var(--ink)] outline-none focus:border-[var(--accent)]"
                  />
                )}
                {editorMode !== 'write' && (
                  <div
                    data-testid="notes-markdown-preview"
                    aria-label="Live Markdown preview"
                    className="min-h-[200px] max-h-[340px] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--sticker)] p-3.5"
                  >
                    <MarkdownPreview content={draftContent} />
                  </div>
                )}
              </div>
            </div>
            <div>
              <label htmlFor="new-note-tags" className="block text-[11.5px] font-medium text-[var(--muted)]">
                Tags
              </label>
              <input
                id="new-note-tags"
                type="text"
                value={draftTags}
                onChange={(e) => setDraftTags(e.target.value)}
                placeholder="Architecture, Research"
                className="mt-1 w-full rounded-xl border border-[var(--border-ink)] bg-[var(--sticker)] px-3.5 py-1.5 text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCreating(false)}
                className="rat-hand-btn px-3.5 py-1.5 text-[12px] font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rat-hand-btn rat-hand-btn-primary px-4 py-1.5 text-[12px] font-medium"
              >
                Save Note
              </button>
              {formProblem && (
                <p role="alert" className="basis-full text-right text-[12px] text-[var(--danger)]">
                  {formProblem}
                </p>
              )}
            </div>
          </form>
        ) : activeNote ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--border)] pb-3">
              <div className="min-w-0 flex-1">
                <label htmlFor="edit-note-title" className="sr-only">
                  Note title
                </label>
                <input
                  id="edit-note-title"
                  type="text"
                  value={activeNote.title}
                  onChange={(e) => onUpdateNote(activeNote.id, e.target.value, activeNote.content)}
                  className="w-full border-0 bg-transparent text-[16px] font-semibold leading-tight text-[var(--ink)] outline-none"
                />
                <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono-tabular text-[11px] text-[var(--muted)]">
                  {activeNote.sourceDocName && (
                    <>
                      <span>{activeNote.sourceDocName}</span>
                      {activeNote.sourcePage && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>p.{activeNote.sourcePage}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                    </>
                  )}
                  <span>
                    {sortBy === 'createdAt' && activeNote.createdAt
                      ? `Created ${formatNoteDateLabel(activeNote.createdAt)}`
                      : `Updated ${formatNoteDateLabel(activeNote.updatedAt)}`}
                  </span>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleExportMarkdown(activeNote)}
                  aria-label={`Export ${activeNote.title} as Markdown`}
                  title="Download .md"
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-ink)] bg-[var(--sticker)] px-2.5 font-mono-tabular text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>.md</span>
                </button>
                {confirmDeleteId === activeNote.id ? (
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--danger)]/40 bg-[var(--danger-subtle)] px-2.5 py-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        onDeleteNote(activeNote.id);
                        setConfirmDeleteId(null);
                      }}
                      className="font-medium text-[var(--danger)] hover:underline cursor-pointer"
                    >
                      Confirm delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(activeNote.id)}
                    aria-label={`Delete note ${activeNote.title}`}
                    title="Delete note"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-ink)] bg-[var(--sticker)] text-[var(--muted)] transition-colors hover:border-[var(--danger)]/50 hover:text-[var(--danger)] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="font-mono-tabular text-[11px] text-[var(--muted)]">markdown</span>
              {modeSwitcher}
            </div>

            <label htmlFor="edit-note-body" className="sr-only">
              Note body
            </label>
            <div
              data-testid={editorMode === 'split' ? 'notes-split-pane' : undefined}
              className={`grid gap-3 ${editorMode === 'split' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'}`}
            >
              {editorMode !== 'preview' && (
                <textarea
                  id="edit-note-body"
                  rows={10}
                  value={activeNote.content}
                  onChange={(e) => onUpdateNote(activeNote.id, activeNote.title, e.target.value)}
                  placeholder="Write Markdown here (**bold**, *italic*, `code`, - lists…)"
                  className="min-h-[240px] w-full resize-y rounded-2xl border border-[var(--border-ink)] bg-[var(--bg-code)] p-3.5 font-mono-tabular text-[12.5px] leading-relaxed text-[var(--ink)] outline-none focus:border-[var(--accent)]"
                />
              )}

              {editorMode !== 'write' && (
                <div
                  data-testid="notes-markdown-preview"
                  aria-label="Live Markdown preview"
                  className="min-h-[240px] max-h-[400px] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--sticker)] p-3.5"
                >
                  <MarkdownPreview content={activeNote.content} />
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--sticker)]/65 px-5 py-10 text-center">
            <p className="max-w-sm text-[13px] text-[var(--muted)]">
              No notes saved yet. Save any workspace response or create a Markdown note here.
            </p>
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="rat-hand-btn rat-hand-btn-primary mt-3.5 px-4 py-1.5 text-[12.5px] font-medium"
            >
              Create first note
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
