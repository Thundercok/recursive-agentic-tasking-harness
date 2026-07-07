import { useState } from 'react';
import { Download, FilePlus2, Search, Trash2 } from 'lucide-react';
import type { SmartNote } from '../types';

interface NotesWorkspaceProps {
  notes: SmartNote[];
  onCreateNote: (title: string, content: string, tags: string[]) => void;
  onUpdateNote: (id: string, title: string, content: string) => void;
  onDeleteNote: (id: string) => void;
}

export function NotesWorkspace({
  notes,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
}: NotesWorkspaceProps) {
  const [search, setSearch] = useState('');
  const [activeId, setActiveId] = useState<string | null>(notes[0]?.id ?? null);
  const [creating, setCreating] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [draftTags, setDraftTags] = useState('');

  const filtered = notes.filter((n) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      n.title.toLowerCase().includes(q) ||
      n.content.toLowerCase().includes(q) ||
      (n.sourceDocName ?? '').toLowerCase().includes(q)
    );
  });

  const activeNote =
    filtered.find((n) => n.id === activeId) ??
    notes.find((n) => n.id === activeId) ??
    filtered[0] ??
    null;

  function handleExportMarkdown(note: SmartNote) {
    const header = `# ${note.title}\n\n${
      note.sourceDocName
        ? `> Nguồn: ${note.sourceDocName}${note.sourcePage ? ` · trang ${note.sourcePage}` : ''}\n\n`
        : ''
    }`;
    const blob = new Blob([header + note.content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${note.title.toLowerCase().replace(/[^a-z0-9\u00C0-\u024F]+/gi, '-')}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleSaveNew(e: React.FormEvent) {
    e.preventDefault();
    if (!draftTitle.trim() || !draftContent.trim()) return;
    const tags = draftTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    onCreateNote(draftTitle.trim(), draftContent.trim(), tags.length ? tags : ['Sổ tay']);
    setDraftTitle('');
    setDraftContent('');
    setDraftTags('');
    setCreating(false);
  }

  return (
    <div className="grid gap-4 sm:grid-cols-[200px_minmax(0,1fr)]">
      {/* Compact Pocket Note List */}
      <div className="flex flex-col gap-2.5 border-b border-[var(--hairline)] pb-3 sm:border-b-0 sm:border-r sm:pb-0 sm:pr-3.5">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm ghi chú…"
              aria-label="Tìm trong ghi chú"
              className="w-full rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] py-1.5 pl-8 pr-2 text-xs text-[var(--ink)] placeholder:text-[var(--muted)]"
            />
          </div>
          <button
            type="button"
            onClick={() => setCreating(true)}
            aria-label="Tạo ghi chú mới"
            title="Tạo ghi chú mới"
            className="die-cut die-cut-active inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl"
          >
            <FilePlus2 className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[260px] space-y-1 overflow-y-auto pr-0.5">
          {filtered.length === 0 ? (
            <p className="py-4 text-center text-xs text-[var(--muted)]">
              Chưa có ghi chú nào khớp.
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
                    setActiveId(note.id);
                  }}
                  className={`w-full rounded-xl border px-2.5 py-2 text-left transition-colors ${
                    selected
                      ? 'border-[color-mix(in_srgb,var(--accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--accent)_14%,var(--sticker))]'
                      : 'border-transparent hover:bg-[color-mix(in_srgb,var(--sticker)_78%,transparent)]'
                  }`}
                >
                  <div className="truncate text-xs font-semibold text-[var(--ink)]">
                    {note.title}
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-[var(--muted)]">
                    {note.sourceDocName
                      ? `${note.sourceDocName}${note.sourcePage ? ` · tr.${note.sourcePage}` : ''}`
                      : note.tags.join(' · ')}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Notebook Page Editor */}
      <div className="min-w-0">
        {creating ? (
          <form onSubmit={handleSaveNew} className="space-y-2.5">
            <h2 className="font-hand text-[22px] font-normal text-[var(--ink)]">
              Trang ghi chú mới
            </h2>
            <div>
              <label htmlFor="new-note-title" className="block text-[11.5px] font-medium text-[var(--muted)]">
                Tiêu đề
              </label>
              <input
                id="new-note-title"
                type="text"
                required
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="Ví dụ: Tóm tắt quy định thi cuối kỳ"
                className="mt-1 w-full rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] px-3 py-1.5 text-xs text-[var(--ink)]"
              />
            </div>
            <div>
              <label htmlFor="new-note-content" className="block text-[11.5px] font-medium text-[var(--muted)]">
                Nội dung (Markdown)
              </label>
              <textarea
                id="new-note-content"
                rows={6}
                required
                value={draftContent}
                onChange={(e) => setDraftContent(e.target.value)}
                placeholder="- Ý chính 1…&#10;- Ý chính 2…"
                className="mt-1 w-full rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] p-2.5 font-mono-tabular text-xs leading-relaxed text-[var(--ink)]"
              />
            </div>
            <div>
              <label htmlFor="new-note-tags" className="block text-[11.5px] font-medium text-[var(--muted)]">
                Thẻ phân loại
              </label>
              <input
                id="new-note-tags"
                type="text"
                value={draftTags}
                onChange={(e) => setDraftTags(e.target.value)}
                placeholder="Học vụ, Ôn thi"
                className="mt-1 w-full rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] px-3 py-1.5 text-xs text-[var(--ink)]"
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-1 font-hand">
              <button
                type="button"
                onClick={() => setCreating(false)}
                className="rat-hand-btn px-3 py-0.5 text-[14.5px]"
              >
                hủy
              </button>
              <button
                type="submit"
                className="die-cut die-cut-active cursor-pointer rounded-full px-4 py-1 text-[15px]"
              >
                lưu ghi chú
              </button>
            </div>
          </form>
        ) : activeNote ? (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <label htmlFor="edit-note-title" className="sr-only">
                  Tiêu đề ghi chú
                </label>
                <input
                  id="edit-note-title"
                  type="text"
                  value={activeNote.title}
                  onChange={(e) => onUpdateNote(activeNote.id, e.target.value, activeNote.content)}
                  className="font-hand w-full border-0 bg-transparent text-[22px] leading-tight text-[var(--ink)] outline-none"
                />
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono-tabular text-[11px] text-[var(--muted)]">
                  {activeNote.sourceDocName && (
                    <>
                      <span>{activeNote.sourceDocName}</span>
                      {activeNote.sourcePage && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>tr.{activeNote.sourcePage}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                    </>
                  )}
                  <span>{activeNote.updatedAt}</span>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5 font-hand">
                <button
                  type="button"
                  onClick={() => handleExportMarkdown(activeNote)}
                  aria-label={`Tải xuống ${activeNote.title} dạng Markdown`}
                  title="Tải xuống .md"
                  className="rat-hand-btn h-7 px-2.5 text-[14px]"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>.md</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteNote(activeNote.id)}
                  aria-label={`Xóa ghi chú ${activeNote.title}`}
                  title="Xóa ghi chú"
                  className="rat-hand-btn h-7 w-7 text-[var(--muted)] hover:text-[var(--danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <label htmlFor="edit-note-body" className="sr-only">
              Nội dung ghi chú
            </label>
            <textarea
              id="edit-note-body"
              rows={8}
              value={activeNote.content}
              onChange={(e) => onUpdateNote(activeNote.id, activeNote.title, e.target.value)}
              className="w-full resize-y rounded-[14px] border border-[var(--hairline)] bg-[var(--sticker)] p-3 font-mono-tabular text-[12.5px] leading-relaxed text-[var(--ink)]"
            />
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <p className="text-xs text-[var(--muted)]">
              Chưa có ghi chú nào. Bạn có thể lưu câu trả lời của Chuột hoặc viết mới.
            </p>
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="die-cut die-cut-active mt-3 cursor-pointer rounded-full px-4 py-1.5 font-hand text-[15.5px]"
            >
              tạo ghi chú đầu tiên
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
