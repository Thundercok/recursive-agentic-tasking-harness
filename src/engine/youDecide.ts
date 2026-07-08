/**
 * "You Decide" box parser — Web Desk parity with `agent_p_core/ask.py`.
 *
 * Parses `<ask>...</ask>` blocks appended by the agent:
 *   <ask>
 *   Restart Colima and retry kit check?
 *   1. Yes, run it *
 *   2. No, I'll do it myself
 *   </ask>
 *
 * First line(s) before options become the question; numbered/bulleted lines
 * (up to 9) become 1-key clickable/pressable options; trailing `*`,
 * `(recommended)`, or `← recommended` marks the agent's pick.
 * If no valid `<ask>` block is present, falls back to a trailing `?` line
 * outside fenced code blocks — never inventing options.
 */

export const MAX_ASK_OPTIONS = 9;

export interface YouDecideAsk {
  question: string;
  options: string[];
  recommended: number | null;
  tagged: boolean;
}

export interface ParsedYouDecide {
  body: string;
  ask: YouDecideAsk | null;
}

const TAG_RE = /<\s*(\/?)\s*ask\s*>/gi;
const BLOCK_RE = /<\s*ask\s*>([\s\S]*?)(?:<\s*\/\s*ask\s*>|$)/gi;
const OPTION_RE = /^\s*(?:\d+[.)]|[-*•])\s+(.+?)\s*$/;
const RECOMMENDED_RE = /\s*(?:\(recommended\)|←\s*recommended|\*)\s*$/i;

function plainText(s: string): string {
  return s
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/`/g, '')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Strip `<ask>...</ask>` spans (and any unclosed trailing `<ask>...` span
 * while a reply is still streaming) so raw markup never flickers in the UI.
 */
export function hideAskBlocks(text: string): string {
  if (!text) return '';
  const out: string[] = [];
  let inAsk = false;
  let pos = 0;
  TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG_RE.exec(text)) !== null) {
    if (!inAsk) {
      out.push(text.slice(pos, match.index));
    }
    inAsk = match[1] === '';
    pos = match.index + match[0].length;
  }
  if (!inAsk) {
    out.push(text.slice(pos));
  }
  return out.join('').replace(/\n{3,}/g, '\n\n').trim();
}

function parseBlockInner(inner: string): YouDecideAsk | null {
  const qParts: string[] = [];
  const options: string[] = [];
  let recommended: number | null = null;

  for (const line of inner.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = OPTION_RE.exec(line);
    if (m && options.length < MAX_ASK_OPTIONS) {
      let opt = m[1].replace(/\*\*/g, '');
      if (RECOMMENDED_RE.test(opt)) {
        opt = opt.replace(RECOMMENDED_RE, '');
        if (recommended === null) {
          recommended = options.length;
        }
      }
      const cleaned = plainText(opt);
      if (cleaned) {
        options.push(cleaned);
      }
    } else if (options.length === 0) {
      qParts.push(line);
    }
  }

  const question = plainText(qParts.join(' '));
  if (!question && options.length === 0) {
    return null;
  }

  return {
    question,
    options,
    recommended,
    tagged: true,
  };
}

function fallbackTrailingQuestion(body: string): ParsedYouDecide {
  const lines = body.split(/\r?\n/);
  let idx = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].trim()) {
      idx = i;
      break;
    }
  }
  if (idx < 0) {
    return { body, ask: null };
  }

  let fences = 0;
  for (let i = 0; i < idx; i += 1) {
    if (lines[i].trimStart().startsWith('```')) {
      fences += 1;
    }
  }

  const cand = lines[idx].trim();
  const endsWithQuestion = cand.replace(/[*_\s]+$/, '').endsWith('?');
  if (fences % 2 === 1 || cand.startsWith('```') || !endsWithQuestion) {
    return { body, ask: null };
  }

  const strippedLeading = cand.replace(/^[#>\-*•0-9.)\s]+/, '');
  const question = plainText(strippedLeading);
  if (!question) {
    return { body, ask: null };
  }

  const rest = lines.slice(0, idx).join('\n').trimEnd();
  return {
    body: rest,
    ask: {
      question,
      options: [],
      recommended: null,
      tagged: false,
    },
  };
}

/**
 * Split an assistant reply into `{ body, ask }`.
 * Mirrors `agent_p_core.ask.parse_ask`.
 */
export function parseYouDecide(text: string): ParsedYouDecide {
  const source = text || '';
  BLOCK_RE.lastIndex = 0;
  const blocks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = BLOCK_RE.exec(source)) !== null) {
    blocks.push(match[1]);
  }

  const body = hideAskBlocks(source);
  if (blocks.length > 0) {
    const ask = parseBlockInner(blocks[blocks.length - 1]);
    if (ask !== null) {
      return { body, ask };
    }
  }

  return fallbackTrailingQuestion(body);
}

/**
 * Plain-text representation for Copy / Save-to-Note without raw `<ask>` tags.
 * Mirrors `agent_p_core.ask.plain_reply`.
 */
export function formatPlainReply(text: string): string {
  const { body, ask } = parseYouDecide(text);
  if (!ask) return body;
  const opts = ask.options.length > 0 ? ` (${ask.options.join(' / ')})` : '';
  const askLine = ask.question
    ? `Asked: ${ask.question}${opts}`
    : `Asked:${opts}`;
  return [body, askLine].filter(Boolean).join('\n').trim();
}

/**
 * Dynamic composer hint matching the spec's 1-key prompt contract.
 */
export function formatAskComposerPlaceholder(ask: YouDecideAsk | null): string | null {
  if (!ask) return null;
  const k = ask.options.length;
  if (k === 1) return 'press 1 to answer · or type a reply…';
  if (k > 1) return `press 1–${k} to answer · or type a reply…`;
  return 'Answer the question above, or type / for commands…';
}
