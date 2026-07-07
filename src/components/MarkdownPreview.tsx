import { Fragment, useMemo } from 'react';
import { parseMarkdownBlocks } from '../engine/markdownPreview';
import type { InlineToken } from '../engine/markdownPreview';

interface MarkdownPreviewProps {
  content: string;
  emptyPlaceholder?: string;
  className?: string;
}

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
          <em key={idx} className="italic text-[var(--ink)]">
            {tok.text}
          </em>
        );
      case 'code':
        return (
          <code
            key={idx}
            className="rounded-md border border-[var(--hairline)] bg-[color-mix(in_srgb,var(--paper-alt)_80%,transparent)] px-1 py-0.5 font-mono-tabular text-[11px] text-[var(--accent)]"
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
            className="font-medium text-[var(--accent)] underline decoration-[color-mix(in_srgb,var(--accent)_45%,transparent)] underline-offset-2 hover:decoration-[var(--accent)]"
          >
            {tok.text}
          </a>
        );
      default:
        return <Fragment key={idx}>{tok.text}</Fragment>;
    }
  });
}

export function MarkdownPreview({
  content,
  emptyPlaceholder = 'Bắt đầu gõ Markdown bên trái để xem trước trực tiếp…',
  className = '',
}: MarkdownPreviewProps) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  if (blocks.length === 0) {
    return (
      <p className={`text-xs italic text-[var(--muted)] ${className}`}>{emptyPlaceholder}</p>
    );
  }

  return (
    <div className={`space-y-2 text-[12.5px] leading-[1.6] text-[var(--ink)] ${className}`}>
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'heading':
            if (block.level === 1) {
              return (
                <h1 key={idx} className="font-hand text-[20px] font-normal leading-snug text-[var(--ink)]">
                  {renderInlineTokens(block.tokens)}
                </h1>
              );
            }
            if (block.level === 2) {
              return (
                <h2 key={idx} className="font-hand text-[17.5px] font-normal leading-snug text-[var(--accent)]">
                  {renderInlineTokens(block.tokens)}
                </h2>
              );
            }
            return (
              <h3 key={idx} className="text-[13px] font-semibold leading-snug text-[var(--ink)]">
                {renderInlineTokens(block.tokens)}
              </h3>
            );

          case 'paragraph':
            return <p key={idx}>{renderInlineTokens(block.tokens)}</p>;

          case 'ul':
            return (
              <ul key={idx} className="list-disc space-y-1 pl-4 marker:text-[var(--accent)]">
                {block.items.map((item, i) => (
                  <li key={i}>{renderInlineTokens(item)}</li>
                ))}
              </ul>
            );

          case 'ol':
            return (
              <ol key={idx} className="list-decimal space-y-1 pl-4 marker:font-mono-tabular marker:text-[var(--accent)]">
                {block.items.map((item, i) => (
                  <li key={i}>{renderInlineTokens(item)}</li>
                ))}
              </ol>
            );

          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_7%,transparent)] py-1 pl-2.5 pr-2 text-[12px] italic text-[var(--muted)]"
              >
                {renderInlineTokens(block.tokens)}
              </blockquote>
            );

          case 'code':
            return (
              <pre
                key={idx}
                className="overflow-x-auto rounded-lg border border-[var(--hairline)] bg-[color-mix(in_srgb,var(--paper-alt)_85%,transparent)] p-2.5 font-mono-tabular text-[11px] leading-relaxed text-[var(--ink)]"
              >
                <code>{block.content}</code>
              </pre>
            );

          case 'hr':
            return <hr key={idx} className="border-0 border-t border-[var(--hairline)] my-2" />;
        }
      })}
    </div>
  );
}
