import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCheck2,
  XCircle,
} from 'lucide-react';
import type { DocxIntegrityReport } from '../engine/docxIntegrity';

export interface DocxIntegrityCardProps {
  report: DocxIntegrityReport;
  compact?: boolean;
  onJumpParagraph?: (paragraphIndex: number) => void;
}

export function DocxIntegrityCard({
  report,
  compact = false,
  onJumpParagraph,
}: DocxIntegrityCardProps) {
  const [showAltered, setShowAltered] = useState(!compact);
  const allClean = report.alteredBodyParagraphs.length === 0;
  const deltaSign = report.wordDelta > 0 ? '+' : '';

  return (
    <section
      aria-label="Document content integrity verification"
      className="rounded-[9px] border border-[var(--border)] bg-[var(--bg-subtle)]/75 overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--border)]">
        <div className="flex items-center gap-2 min-w-0">
          <FileCheck2
            size={14}
            className={allClean ? 'text-[var(--ok)] shrink-0' : 'text-[var(--warning)] shrink-0'}
          />
          <span className="text-[12px] font-semibold text-[var(--ink)] truncate">
            Text kept
          </span>
        </div>
        <span
          className={`inline-flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 font-mono text-[10.5px] font-medium tabular-nums shrink-0 ${
            allClean
              ? 'bg-[var(--ok)]/15 text-[var(--ok)]'
              : 'bg-[var(--warning)]/15 text-[var(--warning)]'
          }`}
        >
          {allClean ? (
            <>
              <CheckCircle2 size={11} />
              100% preserved
            </>
          ) : (
            <>
              <AlertTriangle size={11} />
              {report.alteredBodyParagraphs.length} altered
            </>
          )}
        </span>
      </div>

      <p className="px-3 pt-2 text-[11px] text-[var(--muted)] [overflow-wrap:anywhere]">Compared with {report.inputName}</p>

      {/* Metrics strip */}
      <div className={`grid ${compact ? 'grid-cols-2' : 'grid-cols-3'} gap-x-3 gap-y-2 px-3 py-2.5 text-[11.5px]`}>
        <div>
          <div className="text-[10px] uppercase tracking-[0.06em] text-[var(--muted)]">Words</div>
          <div className="font-mono text-[12px] font-medium text-[var(--ink)] tabular-nums">
            {report.inputWordCount.toLocaleString()} → {report.outputWordCount.toLocaleString()}
            <span className="ml-1 text-[10.5px] text-[var(--muted)]">
              ({deltaSign}{report.wordDelta}, {report.wordDeltaPct}%)
            </span>
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-[0.06em] text-[var(--muted)]">Unchanged</div>
          <div className="font-mono text-[12px] font-medium text-[var(--ink)] tabular-nums">
            {report.unchangedParagraphPct}%
            <span className="ml-1 text-[10.5px] text-[var(--muted)]">
              ({report.unchangedCount}/{report.totalBodyParagraphs} ¶)
            </span>
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-[0.06em] text-[var(--muted)]">New headings</div>
          <div className="font-mono text-[12px] font-medium text-[var(--ink)] tabular-nums">
            +{report.newHeadingsCount}
          </div>
        </div>
      </div>

      {/* Structural checklist row */}
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 border-t border-[var(--border)] px-3 py-2 text-[11px] text-[var(--ink-secondary)]">
        <span className="inline-flex items-center gap-1">
          {report.hasAutoToc ? (
            <CheckCircle2 size={12} className="text-[var(--ok)]" />
          ) : (
            <XCircle size={12} className="text-[var(--warning)]" />
          )}
          <span>Auto TOC</span>
        </span>
        <span className="inline-flex items-center gap-1">
          {report.hasAbbreviationsTable ? (
            <CheckCircle2 size={12} className="text-[var(--ok)]" />
          ) : (
            <XCircle size={12} className="text-[var(--muted)]" />
          )}
          <span>Abbreviations table</span>
        </span>
        {report.citationsCount > 0 ? (
          <span className="font-mono text-[10.5px] text-[var(--muted)] tabular-nums">
            {report.citationsCount} citation{report.citationsCount === 1 ? '' : 's'}
          </span>
        ) : null}
      </div>

      {/* Altered body paragraphs amber callout */}
      {report.alteredBodyParagraphs.length > 0 ? (
        <div className="border-t border-[var(--warning)]/30 bg-[var(--warning)]/[0.07]">
          <button
            type="button"
            onClick={() => setShowAltered((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[11px] font-medium text-[var(--warning)] hover:bg-[var(--warning)]/10 cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5">
              {showAltered ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              {report.alteredBodyParagraphs.length} body paragraph
              {report.alteredBodyParagraphs.length === 1 ? '' : 's'} changed from source
            </span>
          </button>

          {showAltered ? (
            <div className="space-y-2 px-3 pb-2.5 pt-1">
              {report.alteredBodyParagraphs.map((item) => (
                <div
                  key={item.index}
                  className="rounded-[6px] border border-[var(--warning)]/30 bg-[var(--bg)] p-2 text-[11.5px]"
                >
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="font-mono text-[10.5px] font-medium text-[var(--warning)] tabular-nums">
                      Paragraph #{item.index} · {Math.round(item.similarity * 100)}% match
                    </span>
                    {onJumpParagraph ? (
                      <button
                        type="button"
                        onClick={() => onJumpParagraph(item.index)}
                        className="text-[10.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                      >
                        Jump
                      </button>
                    ) : null}
                  </div>
                  <div className="space-y-1 font-mono text-[11px] leading-relaxed">
                    <div className="rounded-[4px] bg-[var(--danger)]/10 px-1.5 py-0.5 text-[var(--danger)]">
                      − {item.before}
                    </div>
                    <div className="rounded-[4px] bg-[var(--ok)]/10 px-1.5 py-0.5 text-[var(--ok)]">
                      + {item.after}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
