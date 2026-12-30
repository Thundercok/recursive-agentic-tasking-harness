import { Fragment, useMemo } from 'react';
import {
  parseMarkdownBlocks,
  tokenizeCodeLine,
  type InlineToken,
  type SyntaxTokenKind,
} from '../engine/markdownPreview';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { copyFeedbackLabel } from '../engine/clipboard';

interface MarkdownPreviewProps {
  content: string;
  emptyPlaceholder?: string;
  className?: string;
  /** Opens a file the text links to; without it such a link is plain text. */
  onOpenFile?: (path: string) => void;
}

const SYNTAX_COLOR: Record<SyntaxTokenKind, string> = {
  plain: 'text-[var(--ink)]',
  keyword: 'text-[var(--accent)]',
  string: 'text-[var(--ink-secondary)]',
  number: 'text-[var(--ink-secondary)]',
  comment: 'text-[var(--muted)] italic',
  function: 'text-[var(--ink)]',
  type: 'text-[var(--ink-secondary)]',
};

function renderInlineTokens(tokens: InlineToken[], onOpenFile?: (path: string) => void) {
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
            className="rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[12.5px] text-[var(--ink)]"
          >
            {tok.text}
          </code>
        );
      case 'file':
        return onOpenFile ? (
          <button
            key={idx}
            type="button"
            title={tok.path}
            onClick={() => onOpenFile(tok.path)}
            className="text-left text-[var(--accent)] underline underline-offset-2 [overflow-wrap:anywhere] cursor-pointer"
          >
            {tok.text}
          </button>
        ) : (
          <span key={idx}>{tok.text}</span>
        );
      case 'link':
        return (
          <a
            key={idx}
            href={tok.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--accent)] underline underline-offset-2"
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

  return (
    <div className="my-3 overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)]">
      <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-1.5 text-[12.5px]">
        <span className="font-mono text-[var(--muted)]">{language || 'text'}</span>
        <button
          type="button"
          onClick={() => void copy(content)}
          className="rounded-[4px] px-2 py-0.5 text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
        >
          {copied ? 'Copied' : copyFeedbackLabel(copyState)}
        </button>
      </div>
      <div className="max-h-[420px] overflow-auto px-3.5 py-3 font-mono text-[12.5px] leading-[1.6] text-[var(--ink)]">
        <pre className="m-0">
          <code>
            {lines.map((line, lineIdx) => {
              if (isDiff) {
                const isAdd = line.startsWith('+') && !line.startsWith('+++');
                const isDel = line.startsWith('-') && !line.startsWith('---');
                return (
                  <div
                    key={lineIdx}
                    className={`-mx-3.5 px-3.5 ${
                      isAdd
                        ? 'text-[var(--ink)]'
                        : isDel
                          ? 'text-[var(--danger)]'
                          : 'text-[var(--muted)]'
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
  emptyPlaceholder = 'Nothing to show yet.',
  className = '',
  onOpenFile,
}: MarkdownPreviewProps) {
  const inline = (tokens: InlineToken[]) => renderInlineTokens(tokens, onOpenFile);
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  if (blocks.length === 0) {
    return <p className={`text-[12.5px] text-[var(--muted)] ${className}`}>{emptyPlaceholder}</p>;
  }

  return (
    <div className={`space-y-3 text-[14px] leading-[1.6] text-[var(--ink)] ${className}`}>
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'heading':
            if (block.level === 1) {
              return (
                <h1 key={idx} className="pt-1 text-[18px] font-semibold text-[var(--ink)]">
                  {inline(block.tokens)}
                </h1>
              );
            }
            if (block.level === 2) {
              return (
                <h2 key={idx} className="pt-1 text-[16px] font-semibold text-[var(--ink)]">
                  {inline(block.tokens)}
                </h2>
              );
            }
            return (
              <h3 key={idx} className="text-[14px] font-semibold text-[var(--ink)]">
                {inline(block.tokens)}
              </h3>
            );

          case 'paragraph':
            return (
              <p key={idx} className="break-words text-[var(--ink)]">
                {inline(block.tokens)}
              </p>
            );

          case 'ul':
            return (
              <ul key={idx} className="list-disc space-y-1 pl-5 marker:text-[var(--muted)]">
                {block.items.map((item, i) => (
                  <li key={i} className="break-words">
                    {inline(item)}
                  </li>
                ))}
              </ul>
            );

          case 'ol':
            return (
              <ol key={idx} start={block.start} className="list-decimal space-y-1 pl-5 marker:text-[var(--muted)]">
                {block.items.map((item, i) => (
                  <li key={i} className="break-words">
                    {inline(item)}
                  </li>
                ))}
              </ol>
            );

          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-[var(--border)] pl-3.5 text-[14px] text-[var(--ink-secondary)]"
              >
                {inline(block.tokens)}
              </blockquote>
            );

          case 'code':
            return <CodeBlock key={idx} language={block.language} content={block.content} />;

          case 'table':
            return (
              <div key={idx} className="my-2 overflow-x-auto border border-[var(--border)] rounded-[6px]">
                <table className="w-full border-collapse text-left text-[12.5px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--muted)]">
                      {block.headers.map((header, hIdx) => (
                        <th key={hIdx} className="whitespace-nowrap px-3 py-2 font-medium">
                          {inline(header)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {block.rows.map((row, rIdx) => (
                      <tr key={rIdx}>
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="px-3 py-2 text-[var(--ink)]">
                            {inline(cell)}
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
