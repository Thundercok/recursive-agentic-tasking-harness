import { Fragment, useMemo } from 'react';
import { Check, Copy } from 'lucide-react';
import {
  parseMarkdownBlocks,
  sanitizeMarkdownHref,
  tokenizeCodeLine,
  type InlineToken,
  type SyntaxTokenKind,
} from '../engine/markdownPreview';
import { HardwareLed } from './HardwareOrnaments';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { copyFeedbackLabel } from '../engine/clipboard';

interface MarkdownPreviewProps {
  content: string;
  emptyPlaceholder?: string;
  className?: string;
}

const SYNTAX_COLOR: Record<SyntaxTokenKind, string> = {
  plain: 'text-[var(--code-ink)]',
  keyword: 'text-[var(--syn-kw)]',
  string: 'text-[var(--syn-str)]',
  number: 'text-[var(--syn-num)]',
  comment: 'text-[var(--syn-cmt)] italic',
  function: 'text-[var(--syn-fn)]',
  type: 'text-[var(--syn-type)]',
};

function renderInlineTokens(tokens: InlineToken[]) {
  return tokens.map((tok, idx) => {
    switch (tok.type) {
      case 'bold':
        return (
          <strong key={idx} className="font-semibold text-[var(--ink)]">
            {tok.text}
          </strong>
        );
      case 'italic':
        return (
          <em key={idx} className="italic text-[var(--ink-secondary)]">
            {tok.text}
          </em>
        );
      case 'code':
        return (
          <code
            key={idx}
            className="rounded-[5px] border border-[var(--border-ink)] bg-[var(--bg-recessed)] px-1.5 py-0.5 font-mono-tabular text-[12px] font-medium text-[var(--accent)] shadow-[inset_0_1px_2px_rgba(6,16,24,0.1)]"
          >
            {tok.text}
          </code>
        );
      case 'link':
        return (
          <a
            key={idx}
            href={tok.href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-[var(--accent)] underline decoration-[color-mix(in_srgb,var(--accent)_40%,transparent)] underline-offset-2 hover:decoration-[var(--accent)]"
          >
            {tok.text}
          </a>
        );
      default:
        return <Fragment key={idx}>{tok.text}</Fragment>;
    }
  });
}

function CodeBlock({ language, content }: { language: string; content: string }) {
  const { state: copyState, copy } = useCopyFeedback(1600);
  const copied = copyState === 'copied';
  const lines = useMemo(() => content.split('\n'), [content]);
  const isDiff = language.toLowerCase() === 'diff' || language.toLowerCase() === 'patch';

  function handleCopy() {
    void copy(content);
  }

  return (
    <div className="owca-code-bay my-3 overflow-hidden" data-surface="code-blueprint">
      <div className="owca-code-bay-header flex items-center justify-between px-3 py-1.5 text-[11px]">
        <div className="flex items-center gap-2">
          <HardwareLed tone={copied ? 'green' : isDiff ? 'amber' : 'teal'} size="xs" />
          <span className="font-mono-tabular font-semibold uppercase tracking-[0.06em] text-[#bce6e6]">
            {language || 'text'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex cursor-pointer items-center gap-1 rounded-[6px] border border-[#1f5c66] bg-[#10363e] px-2.5 py-0.5 text-[11px] font-semibold text-[#daf6f4] transition-all hover:border-[#26d6cd] hover:brightness-110"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-[#4ee89b]" />
                <span className="text-[#4ee89b]">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3 text-[#5eead4]" />
                <span>{copyFeedbackLabel(copyState)}</span>
              </>
            )}
          </button>
        </div>
      </div>
      <div className="max-h-[420px] overflow-auto px-3.5 py-3 font-mono-tabular text-[12px] leading-[1.62] text-[var(--code-ink)]">
        <pre className="m-0">
          <code>
            {lines.map((line, lineIdx) => {
              if (isDiff) {
                const isAdd = line.startsWith('+') && !line.startsWith('+++');
                const isDel = line.startsWith('-') && !line.startsWith('---');
                const isHunk = line.startsWith('@@');
                return (
                  <div
                    key={lineIdx}
                    className={`-mx-3.5 px-3.5 ${
                      isAdd
                        ? 'bg-[var(--syn-diff-add-bg)] text-[var(--syn-diff-add-fg)]'
                        : isDel
                          ? 'bg-[var(--syn-diff-del-bg)] text-[var(--syn-diff-del-fg)]'
                          : isHunk
                            ? 'text-[var(--syn-diff-hunk)]'
                            : 'text-[var(--code-muted)]'
                    }`}
                  >
                    {line || ' '}
                  </div>
                );
              }

              const syntaxTokens = tokenizeCodeLine(line, language);
              return (
                <div key={lineIdx} className="whitespace-pre">
                  {syntaxTokens.map((st, stIdx) => (
                    <span key={stIdx} className={SYNTAX_COLOR[st.kind]}>
                      {st.text}
                    </span>
                  ))}
                  {line.length === 0 ? ' ' : null}
                </div>
              );
            })}
          </code>
        </pre>
      </div>
    </div>
  );
}

export function MarkdownPreview({
  content,
  emptyPlaceholder = 'Nothing to preview yet.',
  className = '',
}: MarkdownPreviewProps) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  if (blocks.length === 0) {
    return (
      <p className={`text-xs text-[var(--muted)] ${className}`}>{emptyPlaceholder}</p>
    );
  }

  return (
    <div className={`space-y-2.5 text-[14px] leading-[1.65] text-[var(--ink)] ${className}`}>
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'heading':
            if (block.level === 1) {
              return (
                <h1 key={idx} className="pt-1 text-[18px] font-semibold tracking-tight text-[var(--ink)]">
                  {renderInlineTokens(block.tokens)}
                </h1>
              );
            }
            if (block.level === 2) {
              return (
                <h2 key={idx} className="pt-1 text-[15.5px] font-semibold tracking-tight text-[var(--ink)]">
                  {renderInlineTokens(block.tokens)}
                </h2>
              );
            }
            if (block.level === 3) {
              return (
                <h3 key={idx} className="text-[14px] font-semibold text-[var(--ink)]">
                  {renderInlineTokens(block.tokens)}
                </h3>
              );
            }
            return (
              <h4 key={idx} className="text-[13.5px] font-semibold text-[var(--ink-secondary)]">
                {renderInlineTokens(block.tokens)}
              </h4>
            );

          case 'paragraph':
            return (
              <p key={idx} className="text-[var(--ink)] break-words">
                {renderInlineTokens(block.tokens)}
              </p>
            );

          case 'ul':
            return (
              <ul key={idx} className="list-disc space-y-1 pl-5 marker:text-[var(--muted)]">
                {block.items.map((item, i) => (
                  <li key={i} className="break-words">
                    {renderInlineTokens(item)}
                  </li>
                ))}
              </ul>
            );

          case 'ol':
            return (
              <ol key={idx} start={block.start} className="list-decimal space-y-1 pl-5 marker:font-mono-tabular marker:text-[var(--muted)]">
                {block.items.map((item, i) => (
                  <li key={i} className="break-words">
                    {renderInlineTokens(item)}
                  </li>
                ))}
              </ol>
            );

          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-3.5 py-2 text-[13px] text-[var(--ink-secondary)]"
              >
                {renderInlineTokens(block.tokens)}
              </blockquote>
            );

          case 'code':
            return <CodeBlock key={idx} language={block.language} content={block.content} />;

          case 'table':
            return (
              <div key={idx} className="my-2 overflow-x-auto rounded-lg border border-[var(--border)]">
                <table className="w-full border-collapse text-left text-[12.5px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--muted)]">
                      {block.headers.map((header, hIdx) => (
                        <th key={hIdx} className="px-3 py-2 font-medium whitespace-nowrap">
                          {renderInlineTokens(header)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {block.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-[var(--bg-elevated)]/50">
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="px-3 py-2 text-[var(--ink)]">
                            {renderInlineTokens(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );

          case 'hr':
            return <hr key={idx} className="my-3 border-0 border-t border-[var(--border)]" />;
        }
      })}
    </div>
  );
}
