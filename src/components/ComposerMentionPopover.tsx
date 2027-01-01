import { FileCode2, FileText, MessageSquare, Sparkles } from 'lucide-react';

export interface MentionCandidate {
  id: string;
  kind: 'file' | 'doc' | 'chat';
  label: string;
  value: string;
  subtitle?: string;
}

export interface InboxPromptTemplate {
  id: string;
  label: string;
  prompt: string;
}

export const INBOX_PROMPT_TEMPLATES: readonly InboxPromptTemplate[] = [
  {
    id: 'report-merge-strict',
    label: 'Report Merge & Strict No-Edit Verification',
    prompt:
      'Merge the attached .doc/.docx inputs into a single formatted .docx report with an automated Word TOC field and an Abbreviations table. STRICT CONSTRAINT: keep 100% of original body paragraphs verbatim without rewriting prose, and output a paragraph-by-paragraph integrity verification summary.',
  },
  {
    id: 'literature-summary',
    label: 'Literature Summary',
    prompt:
      'Read the attached papers and produce a structured comparison table (method, dataset, key metrics, limitations) plus a concise synthesis citing exact section numbers.',
  },
  {
    id: 'code-audit',
    label: 'Code Audit',
    prompt:
      'Audit the referenced files for correctness bugs, edge-case exit codes, path-traversal or injection risks, and missing unit tests. Return a prioritized checklist with exact file:line citations.',
  },
];

/** Extracts an active `@query` token right before the cursor (returns null if not typing a mention). */
export function extractActiveMentionQuery(text: string): { query: string; startIndex: number } | null {
  const m = /(?:^|\s)@([^\s@]{0,48})$/.exec(text);
  if (!m) return null;
  const full = m[0];
  const atOffset = full.lastIndexOf('@');
  const startIndex = text.length - full.length + atOffset;
  return { query: m[1], startIndex };
}

export interface ComposerMentionPopoverProps {
  query: string;
  candidates: readonly MentionCandidate[];
  selectedIndex: number;
  onSelect: (candidate: MentionCandidate) => void;
}

export function ComposerMentionPopover({
  query,
  candidates,
  selectedIndex,
  onSelect,
}: ComposerMentionPopoverProps) {
  if (candidates.length === 0) {
    return (
      <div
        role="status"
        data-testid="composer-mention-empty"
        className="absolute bottom-full left-0 right-0 z-30 mb-1.5 rounded-[9px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px] text-[var(--muted)] shadow-[0_12px_32px_rgba(0,0,0,0.28)]"
      >
        No files, docs, or chats match @{query || '…'}.
      </div>
    );
  }

  return (
    <div
      role="listbox"
      aria-label="Mention suggestions"
      data-testid="composer-mention-popover"
      className="absolute bottom-full left-0 right-0 z-30 mb-1.5 max-h-[220px] overflow-y-auto rounded-[9px] border border-[var(--border)] bg-[var(--bg)] p-1 shadow-[0_12px_32px_rgba(0,0,0,0.28)]"
    >
      <div className="flex items-center justify-between px-2 py-1 font-mono text-[11px] uppercase tracking-[0.08em] text-[var(--muted)]">
        <span>Mention @{query || '…'}</span>
        <span>↑↓ · Enter</span>
      </div>
      {candidates.map((item, idx) => {
        const active = idx === selectedIndex;
        return (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={active}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onSelect(item)}
            className={`flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12.5px] cursor-pointer ${
              active
                ? 'bg-[var(--accent)]/15 text-[var(--ink)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]'
            }`}
          >
            {item.kind === 'doc' ? (
              <FileText size={13} className="shrink-0 text-[var(--accent)]" />
            ) : item.kind === 'chat' ? (
              <MessageSquare size={13} className="shrink-0 text-[var(--ok)]" />
            ) : (
              <FileCode2 size={13} className="shrink-0 text-[var(--muted)]" />
            )}
            <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{item.label}</span>
            {item.subtitle ? (
              <span className="shrink-0 font-mono text-[11px] text-[var(--muted)]">{item.subtitle}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export interface InboxTemplateStripProps {
  onApplyTemplate: (prompt: string) => void;
}

export function InboxTemplateStrip({ onApplyTemplate }: InboxTemplateStripProps) {
  return (
    <div
      data-testid="inbox-template-strip"
      className="mb-1.5 flex flex-wrap items-center gap-1.5"
    >
      <span className="inline-flex items-center gap-1 text-[11px] font-mono uppercase tracking-[0.08em] text-[var(--muted)]">
        <Sparkles size={11} className="text-[var(--accent)]" />
        Templates
      </span>
      {INBOX_PROMPT_TEMPLATES.map((tpl) => (
        <button
          key={tpl.id}
          type="button"
          onClick={() => onApplyTemplate(tpl.prompt)}
          className="rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)]/70 px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--ink)] cursor-pointer transition-colors"
        >
          {tpl.label}
        </button>
      ))}
    </div>
  );
}
