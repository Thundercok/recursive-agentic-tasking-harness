import { useRef, useState } from 'react';
import {
  BookOpen,
  FileText,
  Languages,
  Loader2,
  MessageSquare,
  Search,
  StickyNote,
  Trash2,
  Upload,
} from 'lucide-react';
import type { SmartNote, TranslationRecord, WorkspaceDocument } from '../types';
import type { KnowledgeSubTab } from '../engine/workspaceStore';
import { NotesWorkspace } from './NotesWorkspace';
import { TranslateWorkspace } from './TranslateWorkspace';

interface KnowledgeViewProps {
  activeTab: KnowledgeSubTab;
  onChangeTab: (tab: KnowledgeSubTab) => void;
  documents: WorkspaceDocument[];
  uploading: boolean;
  uploadError: string | null;
  onUploadFiles: (files: FileList) => void;
  onDeleteDocument: (docId: string) => void;
  onOpenPage: (docId: string, pageNumber: number) => void;
  onAskAboutDocument: (doc: WorkspaceDocument) => void;
  notes: SmartNote[];
  onCreateNote: (title: string, content: string, tags: string[]) => void;
  onUpdateNote: (id: string, title: string, content: string) => void;
  onDeleteNote: (id: string) => void;
  translateSource: string;
  translateDirection: 'en-vi' | 'vi-en';
  onChangeTranslateSource: (text: string) => void;
  onChangeTranslateDirection: (dir: 'en-vi' | 'vi-en') => void;
  onTranslate: (text: string, direction: 'en-vi' | 'vi-en') => Promise<void>;
  translateLoading: boolean;
  translateError: string | null;
  activeTranslation: TranslationRecord | null;
  translateHistory: TranslationRecord[];
  onSelectTranslationHistory: (rec: TranslationRecord) => void;
  onSaveTranslationToNotes: (rec: TranslationRecord) => void;
}

const TABS: Array<{ id: KnowledgeSubTab; label: string; icon: typeof FileText }> = [
  { id: 'documents', label: 'Documents', icon: FileText },
  { id: 'notes', label: 'Notes', icon: StickyNote },
  { id: 'translate', label: 'Translate', icon: Languages },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function KnowledgeView({
  activeTab,
  onChangeTab,
  documents,
  uploading,
  uploadError,
  onUploadFiles,
  onDeleteDocument,
  onOpenPage,
  onAskAboutDocument,
  notes,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  translateSource,
  translateDirection,
  onChangeTranslateSource,
  onChangeTranslateDirection,
  onTranslate,
  translateLoading,
  translateError,
  activeTranslation,
  translateHistory,
  onSelectTranslationHistory,
  onSaveTranslationToNotes,
}: KnowledgeViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [docSearch, setDocSearch] = useState('');
  const [dragging, setDragging] = useState(false);
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);

  const filteredDocs = documents.filter((d) => {
    if (!docSearch.trim()) return true;
    const q = docSearch.trim().toLowerCase();
    return d.name.toLowerCase().includes(q) || d.kind.toLowerCase().includes(q);
  });

  return (
    <div
      data-testid="knowledge-view"
      className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6"
    >
      <div className="mx-auto w-full max-w-4xl space-y-4">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div className="min-w-0 flex-1">
            <h1 className="font-hand text-[26px] text-[var(--ink)]">
              Knowledge
            </h1>
            <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
              Indexed local documents for hybrid search &amp; citation, Markdown notes, and bilingual translation.
            </p>
          </div>
          <span className="rat-soft-chip shrink-0 px-2.5 py-0.5 font-mono-tabular text-[11px] text-[var(--ink-secondary)]">
            {documents.length} doc{documents.length === 1 ? '' : 's'} · {notes.length} note
            {notes.length === 1 ? '' : 's'}
          </span>
        </div>

        {/* Sub-tab Switcher */}
        <div
          role="tablist"
          aria-label="Knowledge views"
          className="rat-nav-track inline-flex items-center gap-0.5 p-1"
        >
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            const count =
              tab.id === 'documents'
                ? documents.length
                : tab.id === 'notes'
                  ? notes.length
                  : null;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`knowledge-tab-${tab.id}`}
                onClick={() => onChangeTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 font-hand text-[15.5px] leading-none transition-all cursor-pointer ${
                  active
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
                {count !== null && count > 0 && (
                  <span
                    className={`font-mono-tabular text-[10.5px] ${
                      active ? 'opacity-90' : 'text-[var(--muted)]'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* DOCUMENTS TAB */}
        {activeTab === 'documents' && (
          <div data-testid="knowledge-documents" className="space-y-4">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                  onUploadFiles(e.dataTransfer.files);
                }
              }}
              className={`flex flex-col items-start justify-between gap-3 rounded-2xl border border-dashed p-4 sm:flex-row sm:items-center ${
                dragging
                  ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
                  : 'border-[var(--border-ink)] bg-[var(--sticker)]'
              }`}
            >
              <div className="space-y-0.5">
                <p className="font-hand text-[19px] text-[var(--ink)]">
                  Index local files for grounded retrieval
                </p>
                <p className="text-[12px] text-[var(--muted)]">
                  Drop PDF, Markdown, TXT, JSON, or CSV files here. Parsed locally in-browser and searchable via <code className="font-mono-tabular text-[11.5px]">/rat search</code>.
                </p>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.md,.txt,.json,.csv"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    onUploadFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="rat-hand-btn rat-hand-btn-primary shrink-0 px-4 py-1.5 font-hand text-[15.5px] disabled:opacity-50"
              >
                {uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>{uploading ? 'Indexing…' : 'Upload files'}</span>
              </button>
            </div>

            {uploadError && (
              <div
                role="alert"
                className="rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-subtle)] px-3.5 py-2 text-[12.5px] text-[var(--ink)]"
              >
                {uploadError}
              </div>
            )}

            {documents.length > 0 && (
              <div className="relative max-w-sm">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                <input
                  type="search"
                  value={docSearch}
                  onChange={(e) => setDocSearch(e.target.value)}
                  placeholder="Filter indexed documents…"
                  aria-label="Filter indexed documents"
                  className="w-full rounded-md border border-[var(--border)] bg-[var(--bg-surface)] py-1.5 pl-8 pr-2.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)]"
                />
              </div>
            )}

            {filteredDocs.length > 0 ? (
              <div className="overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--sticker)]">
                <table className="w-full border-collapse text-left text-[12.5px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--bg-elevated)]/60 text-[11px] text-[var(--muted)]">
                      <th className="px-3.5 py-2 font-medium">Document</th>
                      <th className="px-3.5 py-2 font-medium">Type</th>
                      <th className="px-3.5 py-2 text-right font-medium">Pages</th>
                      <th className="px-3.5 py-2 text-right font-medium">Size</th>
                      <th className="px-3.5 py-2 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {filteredDocs.map((doc) => (
                      <tr key={doc.id}>
                        <td className="px-3.5 py-2.5 font-medium text-[var(--ink)]">
                          <span className="block max-w-[260px] truncate">{doc.name}</span>
                        </td>
                        <td className="px-3.5 py-2.5 font-mono-tabular text-[11.5px] uppercase text-[var(--muted)]">
                          {doc.kind}
                        </td>
                        <td className="px-3.5 py-2.5 text-right font-mono-tabular text-[11.5px] text-[var(--ink-secondary)]">
                          {doc.pages.length}
                        </td>
                        <td className="px-3.5 py-2.5 text-right font-mono-tabular text-[11.5px] text-[var(--muted)]">
                          {formatBytes(doc.sizeBytes)}
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => onOpenPage(doc.id, doc.pages[0]?.pageNumber ?? 1)}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-ink)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              <BookOpen className="h-3 w-3" />
                              <span>Read</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onAskAboutDocument(doc)}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-ink)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              <MessageSquare className="h-3 w-3" />
                              <span>Ask</span>
                            </button>
                            {confirmDeleteDocId === doc.id ? (
                              <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--danger)]/40 bg-[var(--danger-subtle)] px-2.5 py-0.5 text-[11px]">
                                <button
                                  type="button"
                                  onClick={() => {
                                    onDeleteDocument(doc.id);
                                    setConfirmDeleteDocId(null);
                                  }}
                                  className="font-medium text-[var(--danger)] hover:underline cursor-pointer"
                                >
                                  Remove
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteDocId(null)}
                                  className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteDocId(doc.id)}
                                aria-label={`Delete ${doc.name}`}
                                className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[var(--border)] text-[var(--muted)] transition-colors hover:border-[var(--danger)]/50 hover:text-[var(--danger)] cursor-pointer"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="rounded-2xl border border-[var(--border)] bg-[var(--sticker)]/70 px-5 py-8 text-center text-[13px] text-[var(--muted)]">
                {documents.length === 0
                  ? 'No indexed documents yet. Upload a PDF, Markdown, or text file above to enable local hybrid search and page citations.'
                  : 'No documents match your filter.'}
              </div>
            )}
          </div>
        )}

        {/* NOTES TAB */}
        {activeTab === 'notes' && (
          <div data-testid="knowledge-notes">
            <NotesWorkspace
              notes={notes}
              onCreateNote={onCreateNote}
              onUpdateNote={onUpdateNote}
              onDeleteNote={onDeleteNote}
            />
          </div>
        )}

        {/* TRANSLATE TAB */}
        {activeTab === 'translate' && (
          <div data-testid="knowledge-translate">
            <TranslateWorkspace
              sourceText={translateSource}
              direction={translateDirection}
              onChangeSource={onChangeTranslateSource}
              onChangeDirection={onChangeTranslateDirection}
              onTranslate={onTranslate}
              loading={translateLoading}
              error={translateError}
              activeRecord={activeTranslation}
              history={translateHistory}
              onSelectHistory={onSelectTranslationHistory}
              onSaveToNotes={onSaveTranslationToNotes}
            />
          </div>
        )}
      </div>
    </div>
  );
}
