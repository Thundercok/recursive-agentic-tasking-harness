export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; href: string }
  | { type: 'file'; text: string; path: string };

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; tokens: InlineToken[] }
  | { type: 'paragraph'; tokens: InlineToken[] }
  | { type: 'ul'; items: InlineToken[][] }
  | { type: 'ol'; start: number; items: InlineToken[][] }
  | { type: 'blockquote'; tokens: InlineToken[] }
  | { type: 'code'; language: string; content: string }
  | { type: 'table'; headers: InlineToken[][]; rows: InlineToken[][][] }
  | { type: 'hr' };

export type SyntaxTokenKind =
  | 'plain'
  | 'keyword'
  | 'string'
  | 'number'
  | 'comment'
  | 'function'
  | 'type';

export interface SyntaxToken {
  kind: SyntaxTokenKind;
  text: string;
}

export function sanitizeMarkdownHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/** The file a link in an answer points to: `file:///a/b.docx`, `/a/b.docx:12` or `src/a.ts#L4`; null for any other link. */
export function linkedFile(target: string): string | null {
  let path = target.trim();
  if (/^file:\/\//i.test(path)) path = path.replace(/^file:\/\/(localhost)?/i, '');
  else if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('#') || path.startsWith('//')) return null;
  try {
    path = decodeURIComponent(path);
  } catch {
    // a stray % is part of the name
  }
  path = path.replace(/(?:#L\d+(?:-L?\d+)?|:\d+(?::\d+)?)$/, '');
  return /[^/]\.[a-z0-9]{1,8}$/i.test(path) ? path : null;
}

const INLINE_PATTERN =
  // Emphasis needs a non-space after the opener and before the closer, so "a * b * c" and "*.ts or *.md" stay text.
  /(`[^`\n]+`|\*\*(?!\s)[^*\n]+?(?<!\s)\*\*|(?<!\w)__(?!\s)[^_\n]+?(?<!\s)__(?!\w)|\[[^\]\n]+\]\((?:[^()\n]|\([^()\n]*\))+\)|\*(?!\s)[^*\n]+?(?<!\s)\*|(?<!\w)_(?!\s)[^_\n]+?(?<!\s)_(?!\w))/g;

export function parseInlineMarkdown(text: string): InlineToken[] {
  if (!text) return [];
  const tokens: InlineToken[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(INLINE_PATTERN)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      tokens.push({ type: 'text', text: text.slice(lastIndex, idx) });
    }
    const raw = match[0];
    if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push({ type: 'code', text: raw.slice(1, -1) });
    } else if (
      (raw.startsWith('**') && raw.endsWith('**')) ||
      (raw.startsWith('__') && raw.endsWith('__'))
    ) {
      tokens.push({ type: 'bold', text: raw.slice(2, -2) });
    } else if (
      (raw.startsWith('*') && raw.endsWith('*')) ||
      (raw.startsWith('_') && raw.endsWith('_'))
    ) {
      tokens.push({ type: 'italic', text: raw.slice(1, -1) });
    } else if (raw.startsWith('[')) {
      // The URL may hold one level of balanced parentheses, e.g. wikipedia's RAII_(programming).
      const linkMatch = raw.match(/^\[([^\]]+)\]\(((?:[^()\n]|\([^()\n]*\))+)\)$/);
      if (linkMatch) {
        const safeHref = sanitizeMarkdownHref(linkMatch[2]);
        if (safeHref) {
          tokens.push({ type: 'link', text: linkMatch[1], href: safeHref });
        } else {
          const path = linkedFile(linkMatch[2]);
          tokens.push(path ? { type: 'file', text: linkMatch[1], path } : { type: 'text', text: linkMatch[1] });
        }
      } else {
        tokens.push({ type: 'text', text: raw });
      }
    } else {
      tokens.push({ type: 'text', text: raw });
    }
    lastIndex = idx + raw.length;
  }

  if (lastIndex < text.length) {
    tokens.push({ type: 'text', text: text.slice(lastIndex) });
  }
  return tokens;
}

function splitTableRow(line: string): string[] {
  const stripped = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return stripped.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    // ```c#, ``` js and ````md (a fence that can hold ``` lines) are fences too.
    const fenceMatch = trimmed.match(/^(`{3,})\s*([^\s`]*)[^`]*$/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const language = fenceMatch[2] || '';
      const closeRe = new RegExp(`^\`{${fence.length},}\\s*$`);
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing fence
      blocks.push({ type: 'code', language, content: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading (# to ######)
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: 'heading', level, tokens: parseInlineMarkdown(headingMatch[2].trim()) });
      i += 1;
      continue;
    }

    // Markdown table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      lines[i + 1].includes('|') &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableRow(trimmed).map((cell) => parseInlineMarkdown(cell));
      i += 2;
      const rows: InlineToken[][][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && !lines[i].trim().startsWith('```')) {
        rows.push(splitTableRow(lines[i]).map((cell) => parseInlineMarkdown(cell)));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', tokens: parseInlineMarkdown(quoteLines.join(' ')) });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: InlineToken[][] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(parseInlineMarkdown(lines[i].trim().replace(/^[-*+]\s+/, '')));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      // Keep the first number: "2. run" after a code block must not restart at 1.
      const start = Number.parseInt(trimmed, 10) || 1;
      const items: InlineToken[][] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(parseInlineMarkdown(lines[i].trim().replace(/^\d+\.\s+/, '')));
        i += 1;
      }
      blocks.push({ type: 'ol', start, items });
      continue;
    }

    // Paragraph (join contiguous plain lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        /^(?:-{3,}|\*{3,}|_{3,})$/.test(cur) ||
        /^#{1,6}\s+/.test(cur) ||
        cur.startsWith('>') ||
        /^[-*+]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length === 0 && i < lines.length) {
      // A line no branch above takes (```inline` text) must still move the loop on.
      paraLines.push(lines[i].trim());
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', tokens: parseInlineMarkdown(paraLines.join(' ')) });
    }
  }

  return blocks;
}

const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'switch', 'case',
  'break', 'continue', 'import', 'export', 'from', 'default', 'async', 'await', 'try', 'catch',
  'finally', 'throw', 'new', 'class', 'extends', 'implements', 'interface', 'type', 'enum',
  'readonly', 'public', 'private', 'protected', 'true', 'false', 'null', 'undefined', 'void',
  'def', 'elif', 'pass', 'with', 'as', 'lambda', 'yield', 'raise', 'None', 'True', 'False',
  'in', 'not', 'and', 'or', 'is', 'struct', 'fn', 'pub', 'mut', 'match', 'impl', 'use', 'mod',
  'select', 'where', 'limit', 'order', 'group', 'echo', 'fi', 'then', 'done', 'do',
]);

const CODE_TOKEN_BODY =
  '"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\'|`(?:\\\\.|[^`\\\\])*`|\\b\\d+(?:\\.\\d+)?\\b|\\b[A-Z][A-Za-z0-9_]*\\b|\\b[a-zA-Z_][a-zA-Z0-9_]*(?=\\s*\\()|\\b[a-zA-Z_][a-zA-Z0-9_]*\\b';

// `//` is floor division in Python and `#` is a private field in JS/TS, so only take the comment markers a language has.
const HASH_ONLY_LANGS = new Set([
  'python', 'py', 'sh', 'bash', 'shell', 'zsh', 'fish', 'console', 'ruby', 'rb', 'yaml', 'yml', 'toml',
  'perl', 'r', 'makefile', 'make', 'dockerfile', 'ini', 'conf', 'nginx', 'powershell', 'ps1', 'elixir', 'nim',
]);
const SLASH_ONLY_LANGS = new Set([
  'js', 'jsx', 'ts', 'tsx', 'javascript', 'typescript', 'mjs', 'cjs', 'json', 'jsonc', 'rust', 'rs', 'go',
  'java', 'kotlin', 'kt', 'swift', 'scala', 'dart', 'c', 'h', 'cpp', 'c++', 'cc', 'hpp', 'cs', 'c#', 'php',
  'css', 'scss', 'less', 'html', 'zig', 'sol', 'groovy',
]);

const codeTokenReCache = new Map<string, RegExp>();

function codeTokenRe(lang: string): RegExp {
  const cached = codeTokenReCache.get(lang);
  if (cached) return cached;
  const markers: string[] = [];
  // `//` right after a colon is a URL (https://…), not a comment.
  if (!HASH_ONLY_LANGS.has(lang)) markers.push('(?<!:)\\/\\/.*$');
  if (!SLASH_ONLY_LANGS.has(lang)) markers.push('#.*$');
  const re = new RegExp(`(${[...markers, CODE_TOKEN_BODY].join('|')})`, 'gm');
  codeTokenReCache.set(lang, re);
  return re;
}

export function tokenizeCodeLine(line: string, language: string): SyntaxToken[] {
  const lang = language.toLowerCase();
  if (!line) return [{ kind: 'plain', text: '' }];

  const tokens: SyntaxToken[] = [];
  let last = 0;

  for (const match of line.matchAll(codeTokenRe(lang))) {
    const idx = match.index ?? 0;
    if (idx > last) {
      tokens.push({ kind: 'plain', text: line.slice(last, idx) });
    }
    const raw = match[0];

    if (raw.startsWith('//') || raw.startsWith('#')) {
      tokens.push({ kind: 'comment', text: raw });
    } else if (raw.startsWith('"') || raw.startsWith("'") || raw.startsWith('`')) {
      tokens.push({ kind: 'string', text: raw });
    } else if (/^\d/.test(raw)) {
      tokens.push({ kind: 'number', text: raw });
    } else if (KEYWORDS.has(raw)) {
      tokens.push({ kind: 'keyword', text: raw });
    } else if (/^[A-Z]/.test(raw)) {
      tokens.push({ kind: 'type', text: raw });
    } else if (line[idx + raw.length] === '(' || /^\s*\(/.test(line.slice(idx + raw.length, idx + raw.length + 4))) {
      tokens.push({ kind: 'function', text: raw });
    } else {
      tokens.push({ kind: 'plain', text: raw });
    }
    last = idx + raw.length;
  }

  if (last < line.length) {
    tokens.push({ kind: 'plain', text: line.slice(last) });
  }
  return tokens;
}
