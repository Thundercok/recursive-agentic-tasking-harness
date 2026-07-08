import { useRef, useState } from 'react';
import {
  BookOpen,
  FileCode,
  FileText,
  FolderOpen,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { WorkspaceDocument } from '../types';

interface DocumentSidebarProps {
  documents: WorkspaceDocument[];
  selectedDocId: string | null;
  onSelectDoc: (docId: string | null) => void;
  onInspectDoc: (docId: string, pageNumber?: number) => void;
  onUploadFiles: (files: FileList) => Promise<void>;
  onDeleteDoc: (docId: string) => void;
  uploading: boolean;
  uploadError: string | null;
  open: boolean;
  onClose: () => void;
  calm: boolean;
  onToggleCalm: () => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DocumentSidebar({
  documents,
  selectedDocId,
  onSelectDoc,
  onInspectDoc,
  onUploadFiles,
  onDeleteDoc,
  uploading,
  uploadError,
  open,
  onClose,
  calm,
  onToggleCalm,
}: DocumentSidebarProps) {
  const [filterText, setFilterText] = useState('');
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const filtered = documents.filter((doc) => {
    if (!filterText.trim()) return true;
    const q = filterText.toLowerCase();
    return (
      doc.name.toLowerCase().includes(q) ||
      doc.category.toLowerCase().includes(q)
    );
  });

  const totalPages = documents.reduce((sum, d) => sum + d.pages.length, 0);

  async function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await onUploadFiles(e.dataTransfer.files);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex" role="dialog" aria-modal="true" aria-label="Thư viện tài liệu">
      <button
        type="button"
        aria-label="Đóng thư viện tài liệu"
        onClick={onClose}
        className="fixed inset-0 bg-[color-mix(in_srgb,var(--ink)_26%,transparent)] backdrop-blur-[2px]"
      />

      <aside className="panel-reveal relative z-10 flex h-full w-[320px] max-w-[88vw] flex-col border-r-[2px] border-[var(--line)] bg-[var(--paper)] shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-start justify-between gap-2 border-b border-[var(--hairline)] px-4 pb-3.5 pt-4">
          <div>
            <h2 className="font-hand text-[24px] leading-none text-[var(--ink)]">
              Thư viện tài liệu
            </h2>
            <p className="mt-1 font-mono-tabular text-[11.5px] text-[var(--muted)]">
              {documents.length} tệp · {totalPages} trang đã lập chỉ mục
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng thư viện"
            className="agent-p-hand-btn h-8 w-8 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3.5 p-4">
          {/* Drop zone for local PDF/MD/TXT ingestion */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            className={`rounded-2xl border-[1.75px] border-dashed p-3 text-center transition-colors ${
              dragging
                ? 'border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_14%,var(--sticker))]'
                : 'border-[color-mix(in_srgb,var(--line)_38%,transparent)] bg-[color-mix(in_srgb,var(--sticker)_75%,transparent)]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.txt,.md,.markdown,.json,.csv"
              multiple
              className="hidden"
              onChange={async (e) => {
                if (e.target.files && e.target.files.length > 0) {
                  await onUploadFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold text-[var(--ink)] transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] disabled:opacity-60"
            >
              <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>{uploading ? 'Đang đọc & lập chỉ mục…' : 'Thả hoặc chọn PDF, MD, TXT'}</span>
            </button>
            {uploadError && (
              <p className="mt-1.5 text-left text-xs text-[var(--danger)]">{uploadError}</p>
            )}
          </div>

          {/* Filter */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
            <input
              type="search"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Lọc tài liệu trong thư viện…"
              aria-label="Lọc tài liệu trong thư viện"
              className="w-full rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] py-2 pl-8 pr-3 text-xs text-[var(--ink)] placeholder:text-[var(--muted)]"
            />
          </div>

          {/* Document Scope List */}
          <div className="flex flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5">
            <button
              type="button"
              onClick={() => {
                onSelectDoc(null);
                onClose();
              }}
              className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                selectedDocId === null
                  ? 'bg-[color-mix(in_srgb,var(--accent)_18%,var(--sticker))] font-semibold text-[var(--ink)] ring-1 ring-[color-mix(in_srgb,var(--accent)_50%,transparent)]'
                  : 'text-[var(--muted)] hover:bg-[color-mix(in_srgb,var(--accent)_8%,transparent)] hover:text-[var(--ink)]'
              }`}
            >
              <span className="flex items-center gap-2 truncate">
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                <span className="truncate">Tất cả tài liệu</span>
              </span>
              <span className="font-mono-tabular text-[11px] opacity-80">{documents.length}</span>
            </button>

            <div className="my-1 h-px bg-[var(--hairline)]" />

            {filtered.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-[var(--muted)]">
                Không tìm thấy tệp khớp với &ldquo;{filterText}&rdquo;.
              </p>
            ) : (
              filtered.map((doc) => {
                const active = selectedDocId === doc.id;
                const Icon = doc.kind === 'md' || doc.kind === 'json' ? FileCode : FileText;
                return (
                  <div
                    key={doc.id}
                    className={`rounded-xl border transition-colors ${
                      active
                        ? 'border-[color-mix(in_srgb,var(--accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--accent)_14%,var(--sticker))]'
                        : 'border-transparent hover:bg-[color-mix(in_srgb,var(--sticker)_78%,transparent)]'
                    }`}
                  >
                    <div className="flex items-start gap-2 p-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectDoc(doc.id);
                          onClose();
                        }}
                        className="flex min-w-0 flex-1 items-start gap-2 text-left"
                      >
                        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-[var(--ink)]">
                            {doc.name}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 font-mono-tabular text-[11px] text-[var(--muted)]">
                            <span>{doc.category}</span>
                            <span aria-hidden="true">·</span>
                            <span>{doc.pages.length} tr</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatSize(doc.sizeBytes)}</span>
                          </div>
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            onInspectDoc(doc.id, doc.pages[0]?.pageNumber ?? 1);
                            onClose();
                          }}
                          title={`Đọc ${doc.name}`}
                          aria-label={`Đọc ${doc.name}`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] hover:text-[var(--ink)]"
                        >
                          <BookOpen className="h-3.5 w-3.5" />
                        </button>
                        {!doc.isSeeded && (
                          <button
                            type="button"
                            onClick={() => onDeleteDoc(doc.id)}
                            title={`Xóa ${doc.name}`}
                            aria-label={`Xóa ${doc.name}`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[color-mix(in_srgb,var(--danger)_15%,transparent)] hover:text-[var(--danger)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Quiet Drawer Footer: Calm Motion Toggle */}
        <div className="flex items-center justify-between border-t border-[var(--hairline)] px-4 py-3">
          <span className="text-xs text-[var(--muted)]">Hiệu ứng nhẹ nhàng</span>
          <button
            type="button"
            aria-pressed={calm}
            onClick={onToggleCalm}
            className={`agent-p-hand-btn font-hand px-3 py-0.5 text-[14px] ${
              calm ? 'bg-[var(--accent)] text-[var(--accent-fg)]' : ''
            }`}
          >
            {calm ? 'đang giảm chuyển động' : 'giảm chuyển động'}
          </button>
        </div>
      </aside>
    </div>
  );
}
