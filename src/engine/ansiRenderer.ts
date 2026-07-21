export type AnsiTheme = 'light' | 'dark';

export interface AnsiStyleState {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  inverse: boolean;
}

export interface AnsiSpan {
  text: string;
  fg: string | null;
  bg: string | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
}

export interface AnsiLine {
  id: number;
  spans: AnsiSpan[];
  plain: string;
}

const DARK_ANSI_16: readonly string[] = [
  '#1a1d24', // 0 black
  '#ff6b6b', // 1 red
  '#8bd47e', // 2 green
  '#ffd166', // 3 yellow
  '#5dade2', // 4 blue
  '#d7a6f3', // 5 magenta
  '#5fd7ff', // 6 cyan
  '#e6e8ec', // 7 white
  '#6c7382', // 8 bright black
  '#ff8585', // 9 bright red
  '#a8e6a1', // 10 bright green
  '#ffe08a', // 11 bright yellow
  '#85c7f2', // 12 bright blue
  '#e4bff8', // 13 bright magenta
  '#8ce4ff', // 14 bright cyan
  '#ffffff', // 15 bright white
];

const LIGHT_ANSI_16: readonly string[] = [
  '#2b241d', // 0 black
  '#b43b30', // 1 red
  '#2a6b42', // 2 green
  '#9c5f0e', // 3 yellow
  '#22598a', // 4 blue
  '#6f3e8c', // 5 magenta
  '#176b75', // 6 cyan
  '#5c5246', // 7 white
  '#75695b', // 8 bright black
  '#c94538', // 9 bright red
  '#317d4d', // 10 bright green
  '#b06d14', // 11 bright yellow
  '#2c6ba3', // 12 bright blue
  '#844ca6', // 13 bright magenta
  '#1e7e8a', // 14 bright cyan
  '#1f1a15', // 15 bright white
];

const DEFAULT_FG: Record<AnsiTheme, string> = {
  light: '#26201a',
  dark: '#e6e8ec',
};

const DEFAULT_BG: Record<AnsiTheme, string> = {
  light: '#faf6ed',
  dark: '#090a0c',
};

export function createInitialAnsiStyle(): AnsiStyleState {
  return {
    fg: null,
    bg: null,
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    strikethrough: false,
    inverse: false,
  };
}

function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

/**
 * Resolve an xterm 256-color index (0-255) to an RGB/hex CSS color string.
 */
export function resolveAnsi256Color(index: number, theme: AnsiTheme = 'dark'): string {
  const idx = clampByte(index);
  if (idx < 16) {
    return theme === 'light' ? LIGHT_ANSI_16[idx] : DARK_ANSI_16[idx];
  }
  if (idx < 232) {
    const cube = idx - 16;
    const r = Math.floor(cube / 36);
    const g = Math.floor((cube % 36) / 6);
    const b = cube % 6;
    const levels = [0, 95, 135, 175, 215, 255];
    const rv = levels[r];
    const gv = levels[g];
    const bv = levels[b];
    // Darken overly bright cube colors slightly in light linen mode for readability
    if (theme === 'light' && rv * 0.299 + gv * 0.587 + bv * 0.114 > 195) {
      return `rgb(${Math.round(rv * 0.62)}, ${Math.round(gv * 0.62)}, ${Math.round(bv * 0.62)})`;
    }
    return `rgb(${rv}, ${gv}, ${bv})`;
  }
  const gray = 8 + (idx - 232) * 10;
  if (theme === 'light' && gray > 190) {
    const adjusted = Math.max(48, 255 - gray + 40);
    return `rgb(${adjusted}, ${adjusted}, ${adjusted})`;
  }
  return `rgb(${gray}, ${gray}, ${gray})`;
}

/**
 * Apply an SGR parameter list (e.g. "1;32" or "38;5;208" or "38;2;180;80;220") to the current style state.
 */
export function applySgrParams(
  state: AnsiStyleState,
  rawParams: string,
  theme: AnsiTheme = 'dark'
): AnsiStyleState {
  const next: AnsiStyleState = { ...state };
  const palette = theme === 'light' ? LIGHT_ANSI_16 : DARK_ANSI_16;
  const tokens = rawParams === '' ? [0] : rawParams.split(';').map((p) => (p === '' ? 0 : Number(p)));

  for (let i = 0; i < tokens.length; i += 1) {
    const code = tokens[i];
    if (!Number.isFinite(code)) continue;

    if (code === 0) {
      next.fg = null;
      next.bg = null;
      next.bold = false;
      next.dim = false;
      next.italic = false;
      next.underline = false;
      next.strikethrough = false;
      next.inverse = false;
    } else if (code === 1) {
      next.bold = true;
    } else if (code === 2) {
      next.dim = true;
    } else if (code === 3) {
      next.italic = true;
    } else if (code === 4) {
      next.underline = true;
    } else if (code === 7) {
      next.inverse = true;
    } else if (code === 9) {
      next.strikethrough = true;
    } else if (code === 21 || code === 22) {
      next.bold = false;
      next.dim = false;
    } else if (code === 23) {
      next.italic = false;
    } else if (code === 24) {
      next.underline = false;
    } else if (code === 27) {
      next.inverse = false;
    } else if (code === 29) {
      next.strikethrough = false;
    } else if (code >= 30 && code <= 37) {
      next.fg = palette[code - 30];
    } else if (code === 39) {
      next.fg = null;
    } else if (code >= 40 && code <= 47) {
      next.bg = palette[code - 40];
    } else if (code === 49) {
      next.bg = null;
    } else if (code >= 90 && code <= 97) {
      next.fg = palette[code - 90 + 8];
    } else if (code >= 100 && code <= 107) {
      next.bg = palette[code - 100 + 8];
    } else if (code === 38 || code === 48) {
      const isFg = code === 38;
      const mode = tokens[i + 1];
      if (mode === 5 && i + 2 < tokens.length) {
        const color = resolveAnsi256Color(tokens[i + 2], theme);
        if (isFg) next.fg = color;
        else next.bg = color;
        i += 2;
      } else if (mode === 2 && i + 4 < tokens.length) {
        const r = clampByte(tokens[i + 2]);
        const g = clampByte(tokens[i + 3]);
        const b = clampByte(tokens[i + 4]);
        const color = `rgb(${r}, ${g}, ${b})`;
        if (isFg) next.fg = color;
        else next.bg = color;
        i += 4;
      }
    }
  }

  return next;
}

// Matches SGR (\x1b[...m), non-SGR CSI (\x1b[...X), OSC (\x1b]...BEL/ST), charset designations
// (\x1b(B from tput sgr0), 2-byte ESC sequences (\x1b7/\x1b8 cursor save/restore, \x1b= keypad), and a lone ESC.
const ANSI_TOKEN_RE =
  // eslint-disable-next-line no-control-regex
  /\x1b\[([0-9;:]*)m|\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P^_X][^\x1b]*(?:\x1b\\)?|\x1b[ -/]+[0-~]|\x1b[0-?@-Z\\-_`-~]|\x1b/g;

function buildSpan(text: string, state: AnsiStyleState, theme: AnsiTheme): AnsiSpan {
  const fg = state.inverse ? state.bg ?? DEFAULT_BG[theme] : state.fg;
  const bg = state.inverse ? state.fg ?? DEFAULT_FG[theme] : state.bg;
  return {
    text,
    fg,
    bg,
    bold: state.bold,
    dim: state.dim,
    italic: state.italic,
    underline: state.underline,
    strikethrough: state.strikethrough,
  };
}

function sameSpanStyle(a: AnsiSpan, b: AnsiSpan): boolean {
  return (
    a.fg === b.fg &&
    a.bg === b.bg &&
    a.bold === b.bold &&
    a.dim === b.dim &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strikethrough === b.strikethrough
  );
}

/**
 * ITU colon colours: 38:2:CS:R:G:B and 38:2::R:G:B carry a colour-space field that the
 * semicolon form has not, so drop it before turning colons into semicolons.
 */
function colonSgrToSemicolons(params: string): string {
  return params
    .split(';')
    .map((p) => {
      if (!p.includes(':')) return p;
      const sub = p.split(':');
      if ((sub[0] === '38' || sub[0] === '48' || sub[0] === '58') && sub[1] === '2' && sub.length >= 6) {
        return [sub[0], '2', ...sub.slice(sub.length - 3)].join(';');
      }
      return sub.join(';');
    })
    .join(';');
}

/**
 * Parse an ANSI-encoded single line into React-safe styled spans while stripping non-SGR escape codes.
 */
export function parseAnsiLine(
  input: string,
  theme: AnsiTheme = 'dark',
  initialState?: AnsiStyleState
): { spans: AnsiSpan[]; plain: string; nextState: AnsiStyleState } {
  let state = initialState ? { ...initialState } : createInitialAnsiStyle();
  const spans: AnsiSpan[] = [];
  let plain = '';

  // Handle carriage-return progress overwrites (\r without \n keeps the final visible segment)
  let effective = input;
  if (effective.includes('\r')) {
    const parts = effective.split('\r');
    // A trailing \r (or \r\r) overwrites nothing: show the last segment with text.
    let last = parts.length - 1;
    while (last > 0 && parts[last] === '') last -= 1;
    // Colours set in the overwritten segments still carry over to what is shown.
    for (const hidden of parts.slice(0, last)) {
      ANSI_TOKEN_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = ANSI_TOKEN_RE.exec(hidden)) !== null) {
        if (m[1] !== undefined) state = applySgrParams(state, colonSgrToSemicolons(m[1]), theme);
      }
    }
    effective = parts[last] ?? '';
  }

  // Backspace removes the character before it (man pages overstrike "N\bN" for bold); dropping only the \b
  // showed "NNAAMMEE" for NAME.
  // eslint-disable-next-line no-control-regex
  while (/[^\x08\x1b]\x08/.test(effective)) effective = effective.replace(/[^\x08\x1b]\x08/g, '');

  // Strip non-printable C0 control chars except \t, ESC (\x1b) and BEL (\x07): BEL ends OSC sequences (hyperlinks,
  // window titles), and removing it first left their text ("8;;https://…") on screen. A BEL outside one goes below.
  // eslint-disable-next-line no-control-regex
  effective = effective.replace(/[\x00-\x06\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g, '');

  ANSI_TOKEN_RE.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = ANSI_TOKEN_RE.exec(effective)) !== null) {
    const chunk = match.index > lastIndex ? effective.slice(lastIndex, match.index).replace(/\x07/g, '') : '';
    if (chunk) {
      plain += chunk;
      const span = buildSpan(chunk, state, theme);
      const prev = spans[spans.length - 1];
      if (prev && sameSpanStyle(prev, span)) {
        prev.text += span.text;
      } else {
        spans.push(span);
      }
    }

    // Group 1 is present only for SGR sequences (\x1b[...m)
    if (match[1] !== undefined) {
      state = applySgrParams(state, colonSgrToSemicolons(match[1]), theme);
    }
    lastIndex = ANSI_TOKEN_RE.lastIndex;
  }

  const tail = lastIndex < effective.length ? effective.slice(lastIndex).replace(/\x07/g, '') : '';
  if (tail) {
    plain += tail;
    const span = buildSpan(tail, state, theme);
    const prev = spans[spans.length - 1];
    if (prev && sameSpanStyle(prev, span)) {
      prev.text += span.text;
    } else {
      spans.push(span);
    }
  }

  return { spans, plain, nextState: state };
}

/**
 * Parse a complete multi-line ANSI string into styled lines, carrying SGR style state across lines.
 */
export function parseAnsiText(input: string, theme: AnsiTheme = 'dark'): AnsiLine[] {
  if (!input) return [];
  const rawLines = input.replace(/\r\n/g, '\n').split('\n');
  let state = createInitialAnsiStyle();
  const lines: AnsiLine[] = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const parsed = parseAnsiLine(rawLines[i], theme, state);
    state = parsed.nextState;
    lines.push({
      id: i,
      spans: parsed.spans,
      plain: parsed.plain,
    });
  }

  return lines;
}

/**
 * Pure helper for auto-scroll pinning: returns true when the scroll container is within `thresholdPx`
 * of the bottom edge.
 */
export function isScrolledNearBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  thresholdPx = 28
): boolean {
  if (scrollHeight <= clientHeight + 1) return true;
  return scrollHeight - (scrollTop + clientHeight) <= thresholdPx;
}
