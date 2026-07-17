import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { Terminal as XTerm, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import {
  PTY_MAX_INPUT_BYTES,
  createPtyInputQueue,
  splitPtyInputByBytes,
  type PtyInputQueue,
} from '../engine/ptyInputQueue';
import { isScrolledNearBottom } from '../engine/ansiRenderer';

export type TerminalThemeMode = 'light' | 'dark';

export interface TerminalWindowMetrics {
  cols: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
  fontSize: number;
  shellLabel: string;
  termTheme: TerminalThemeMode;
  status: 'connecting' | 'connected' | 'exited' | 'error';
  transport: 'ws' | 'sse' | null;
}

export interface DebugTerminalPtyHandle {
  focus: () => void;
  restart: () => void;
  toggleSearch: () => void;
  toggleTheme: () => void;
}

interface DebugTerminalPtyProps {
  onMetricsChange?: (metrics: TerminalWindowMetrics) => void;
}

const DEFAULT_FONT_SIZE = 13;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 22;

// Authentic Ghostty / macOS Terminal neutral dark palette (no fake sci-fi neon tint)
const DARK_XTERM_THEME: ITheme = {
  background: '#0e1014',
  foreground: '#e6edf3',
  cursor: '#e6edf3',
  cursorAccent: '#0e1014',
  selectionBackground: 'rgba(136, 192, 255, 0.28)',
  black: '#161b22',
  red: '#ff7b72',
  green: '#3fb950',
  yellow: '#d29922',
  blue: '#58a6ff',
  magenta: '#bc8cff',
  cyan: '#39c5cf',
  white: '#b1bac4',
  brightBlack: '#6e7681',
  brightRed: '#ffa198',
  brightGreen: '#56d364',
  brightYellow: '#e3b341',
  brightBlue: '#79c0ff',
  brightMagenta: '#d2a8ff',
  brightCyan: '#56d4dd',
  brightWhite: '#f0f6fc',
};

const LIGHT_XTERM_THEME: ITheme = {
  background: '#ffffff',
  foreground: '#1f2328',
  cursor: '#1f2328',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(9, 105, 218, 0.2)',
  black: '#24292f',
  red: '#cf222e',
  green: '#116329',
  yellow: '#4d2d00',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#6e7781',
  brightBlack: '#57606a',
  brightRed: '#a40e26',
  brightGreen: '#1a7f37',
  brightYellow: '#633c01',
  brightBlue: '#218bff',
  brightMagenta: '#a475f9',
  brightCyan: '#3192aa',
  brightWhite: '#8c959f',
};

function decodeBase64ToUint8(b64: string): Uint8Array {
  const binary = window.atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function buildPtyWsUrl(sessionId: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/debug/terminal/pty/ws?sessionId=${encodeURIComponent(sessionId)}`;
}

function measureCellDims(term: XTerm | null, fontSize: number): { cellWidth: number; cellHeight: number } {
  const coreDims = (
    term as unknown as {
      _core?: { _renderService?: { dimensions?: { css?: { cell?: { width?: number; height?: number } } } } };
    } | null
  )?._core?._renderService?.dimensions?.css?.cell;
  if (
    coreDims &&
    typeof coreDims.width === 'number' &&
    coreDims.width > 2 &&
    typeof coreDims.height === 'number' &&
    coreDims.height > 4
  ) {
    return { cellWidth: coreDims.width, cellHeight: coreDims.height };
  }
  return {
    cellWidth: fontSize * 0.602,
    cellHeight: Math.ceil(fontSize * 1.24),
  };
}

function stopOrphanSession(sessionId: string): void {
  void fetch('/api/debug/terminal/pty/stop', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  }).catch(() => {});
}

export const DebugTerminalPty = forwardRef<DebugTerminalPtyHandle, DebugTerminalPtyProps>(
  function DebugTerminalPty({ onMetricsChange }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const searchInputRef = useRef<HTMLInputElement | null>(null);
    const termRef = useRef<XTerm | null>(null);
    const fitRef = useRef<FitAddon | null>(null);
    const searchRef = useRef<SearchAddon | null>(null);
    const sessionIdRef = useRef<string | null>(null);
    const sessionSeqRef = useRef(0);
    const mountedRef = useRef(true);
    const wsRef = useRef<WebSocket | null>(null);
    const wsPingRef = useRef<number | null>(null);
    const eventSourceRef = useRef<EventSource | null>(null);
    const inputQueueRef = useRef<PtyInputQueue | null>(null);
    const lastDimsRef = useRef<{ cols: number; rows: number }>({ cols: 100, rows: 30 });
    const ptyPinnedRef = useRef(true);

    const [shellName, setShellName] = useState<string>('bash');
    const [oscTitle, setOscTitle] = useState<string>('');
    const [transport, setTransport] = useState<'ws' | 'sse' | null>(null);
    const [status, setStatus] = useState<'connecting' | 'connected' | 'exited' | 'error'>('connecting');
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const [dims, setDims] = useState<{ cols: number; rows: number }>({ cols: 100, rows: 30 });
    const [fontSize, setFontSize] = useState<number>(DEFAULT_FONT_SIZE);
    const [termTheme, setTermTheme] = useState<TerminalThemeMode>('dark');
    const [searchOpen, setSearchOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');

    useEffect(() => {
      if (!onMetricsChange) return;
      const { cellWidth, cellHeight } = measureCellDims(termRef.current, fontSize);
      onMetricsChange({
        cols: dims.cols,
        rows: dims.rows,
        cellWidth,
        cellHeight,
        fontSize,
        shellLabel: oscTitle || shellName,
        termTheme,
        status,
        transport,
      });
    }, [dims.cols, dims.rows, fontSize, onMetricsChange, oscTitle, shellName, status, termTheme, transport]);

    const appendPtyOutputBytes = useCallback((bytes: Uint8Array) => {
      const term = termRef.current;
      if (!term) return;
      term.write(bytes, () => {
        if (ptyPinnedRef.current && termRef.current) {
          termRef.current.scrollToBottom();
        }
      });
    }, []);

    const postInputChunk = useCallback(async (chunk: string) => {
      const sid = sessionIdRef.current;
      if (!sid || !chunk) return;
      await fetch('/api/debug/terminal/pty/input', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid, data: chunk }),
      });
    }, []);

    if (!inputQueueRef.current) {
      inputQueueRef.current = createPtyInputQueue({
        sendChunk: postInputChunk,
        maxChunkChars: 4096,
      });
    }

    const sendInput = useCallback((data: string) => {
      if (!data || !sessionIdRef.current) return;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          // The server rejects any message over 8 KB, so send a big paste in pieces.
          for (const piece of splitPtyInputByBytes(data, PTY_MAX_INPUT_BYTES)) {
            ws.send(JSON.stringify({ t: 'in', d: piece }));
          }
          return;
        } catch {
          // Fall through to FIFO HTTP POST queue
        }
      }
      inputQueueRef.current?.enqueue(data);
    }, []);

    const syncResizeToServer = useCallback(async (cols: number, rows: number, force = false) => {
      const safeCols = Math.max(20, Math.min(320, Math.round(cols)));
      const safeRows = Math.max(6, Math.min(120, Math.round(rows)));
      const prev = lastDimsRef.current;
      if (!force && prev.cols === safeCols && prev.rows === safeRows) return;
      lastDimsRef.current = { cols: safeCols, rows: safeRows };
      setDims((cur) =>
        cur.cols === safeCols && cur.rows === safeRows ? cur : { cols: safeCols, rows: safeRows }
      );
      const sid = sessionIdRef.current;
      if (!sid) return;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ t: 'resize', cols: safeCols, rows: safeRows }));
          return;
        } catch {
          // Fall through to HTTP resize
        }
      }
      try {
        await fetch('/api/debug/terminal/pty/resize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: sid, cols: safeCols, rows: safeRows }),
        });
      } catch {
        // ignore
      }
    }, []);

    const fitAndSync = useCallback(
      (forceServerSync = false) => {
        const term = termRef.current;
        const fit = fitRef.current;
        if (!term || !fit) return;
        try {
          fit.fit();
          void syncResizeToServer(term.cols, term.rows, forceServerSync);
        } catch {
          // ignore resize before open
        }
      },
      [syncResizeToServer]
    );

    const closeTransports = useCallback(() => {
      if (wsPingRef.current !== null) {
        window.clearInterval(wsPingRef.current);
        wsPingRef.current = null;
      }
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
    }, []);

    const stopCurrentSession = useCallback(async () => {
      inputQueueRef.current?.reset();
      closeTransports();
      if (mountedRef.current) {
        setTransport(null);
      }
      const sid = sessionIdRef.current;
      sessionIdRef.current = null;
      if (sid) {
        stopOrphanSession(sid);
      }
    }, [closeTransports]);

    const attachSseFallback = useCallback(
      (sid: string, seq: number) => {
        if (!mountedRef.current || sessionSeqRef.current !== seq || sessionIdRef.current !== sid) return;
        const es = new EventSource(
          `/api/debug/terminal/pty/stream?sessionId=${encodeURIComponent(sid)}`
        );
        eventSourceRef.current = es;

        es.addEventListener('meta', () => {
          if (!mountedRef.current || sessionSeqRef.current !== seq || sessionIdRef.current !== sid) {
            es.close();
            return;
          }
          setTransport('sse');
          setStatus('connected');
          fitAndSync(true);
          termRef.current?.focus();
        });

        es.addEventListener('out', (ev) => {
          if (sessionIdRef.current !== sid) return;
          try {
            const parsed = JSON.parse((ev as MessageEvent<string>).data) as { d?: string };
            if (parsed.d) {
              appendPtyOutputBytes(decodeBase64ToUint8(parsed.d));
            }
          } catch {
            // ignore malformed frame
          }
        });

        es.addEventListener('error', (ev) => {
          const raw = (ev as MessageEvent<string>).data;
          if (raw) {
            try {
              const parsed = JSON.parse(raw) as { message?: string };
              if (parsed.message) {
                termRef.current?.writeln(`\r\n\x1b[31m${parsed.message}\x1b[0m`);
              }
            } catch {
              // ignore transport event
            }
          }
        });

        es.addEventListener('exit', (ev) => {
          let code = 0;
          try {
            const parsed = JSON.parse((ev as MessageEvent<string>).data) as { code?: number };
            code = typeof parsed.code === 'number' ? parsed.code : 0;
          } catch {
            // ignore
          }
          es.close();
          if (eventSourceRef.current === es) {
            eventSourceRef.current = null;
          }
          if (sessionIdRef.current === sid) {
            sessionIdRef.current = null;
          }
          if (mountedRef.current) {
            setStatus('exited');
          }
          termRef.current?.writeln(`\r\n\x1b[90m[Process completed (exit ${code})]\x1b[0m`);
        });
      },
      [appendPtyOutputBytes, fitAndSync]
    );

    const startSession = useCallback(async () => {
      const seq = ++sessionSeqRef.current;
      setStatus('connecting');
      setErrorMsg(null);
      setOscTitle('');
      ptyPinnedRef.current = true;

      try {
        await stopCurrentSession();
        if (!mountedRef.current || sessionSeqRef.current !== seq) return;

        const term = termRef.current;
        const fit = fitRef.current;
        let cols = 100;
        let rows = 30;

        if (term && fit) {
          term.reset();
          try {
            fit.fit();
            cols = Math.max(20, Math.min(320, term.cols));
            rows = Math.max(6, Math.min(120, term.rows));
          } catch {
            // fallback to defaults
          }
        }
        lastDimsRef.current = { cols, rows };
        setDims({ cols, rows });

        const resp = await fetch('/api/debug/terminal/pty/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cols, rows }),
        });

        const payload = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          sessionId?: string;
          shellName?: string;
          error?: string;
        } | null;

        if (!mountedRef.current || sessionSeqRef.current !== seq) {
          if (payload?.sessionId) {
            stopOrphanSession(payload.sessionId);
          }
          return;
        }

        if (!resp.ok || !payload?.ok || !payload.sessionId) {
          setStatus('error');
          setErrorMsg(payload?.error || `Failed to start shell (${resp.status}).`);
          return;
        }

        const sid = payload.sessionId;
        sessionIdRef.current = sid;
        if (payload.shellName) setShellName(payload.shellName);

        if (typeof WebSocket !== 'undefined') {
          let opened = false;
          let fellBack = false;
          // Allow up to 2.5s for Cloud Run / proxy TLS WebSocket upgrade before SSE fallback
          const fallbackTimer = window.setTimeout(() => {
            if (!opened && !fellBack && mountedRef.current && sessionSeqRef.current === seq && sessionIdRef.current === sid) {
              fellBack = true;
              try {
                ws.close();
              } catch {
                // ignore
              }
              attachSseFallback(sid, seq);
            }
          }, 2500);

          const ws = new WebSocket(buildPtyWsUrl(sid));
          wsRef.current = ws;

          ws.addEventListener('open', () => {
            if (fellBack || !mountedRef.current || sessionSeqRef.current !== seq || sessionIdRef.current !== sid) {
              ws.close();
              return;
            }
            opened = true;
            window.clearTimeout(fallbackTimer);
            setTransport('ws');
            setStatus('connected');
            fitAndSync(true);
            termRef.current?.focus();
            wsPingRef.current = window.setInterval(() => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ t: 'ping' }));
              }
            }, 20_000);
          });

          ws.addEventListener('message', (ev) => {
            if (sessionIdRef.current !== sid) return;
            try {
              const msg = JSON.parse(String(ev.data)) as {
                t?: string;
                d?: string;
                code?: number;
                message?: string;
              };
              if (msg.t === 'out' && msg.d) {
                appendPtyOutputBytes(decodeBase64ToUint8(msg.d));
              } else if (msg.t === 'error' && msg.message) {
                termRef.current?.writeln(`\r\n\x1b[31m${msg.message}\x1b[0m`);
              } else if (msg.t === 'exit') {
                const code = typeof msg.code === 'number' ? msg.code : 0;
                if (wsPingRef.current !== null) {
                  window.clearInterval(wsPingRef.current);
                  wsPingRef.current = null;
                }
                if (wsRef.current === ws) wsRef.current = null;
                if (sessionIdRef.current === sid) sessionIdRef.current = null;
                if (mountedRef.current) {
                  setStatus('exited');
                }
                termRef.current?.writeln(`\r\n\x1b[90m[Process completed (exit ${code})]\x1b[0m`);
              }
            } catch {
              // ignore malformed frame
            }
          });

          const triggerFallback = () => {
            window.clearTimeout(fallbackTimer);
            if (!opened && !fellBack && mountedRef.current && sessionSeqRef.current === seq && sessionIdRef.current === sid) {
              fellBack = true;
              if (wsRef.current === ws) wsRef.current = null;
              attachSseFallback(sid, seq);
            }
          };

          ws.addEventListener('error', triggerFallback);
          ws.addEventListener('close', () => {
            if (wsPingRef.current !== null) {
              window.clearInterval(wsPingRef.current);
              wsPingRef.current = null;
            }
            if (!opened) {
              triggerFallback();
            } else if (wsRef.current === ws) {
              wsRef.current = null;
            }
          });
        } else {
          attachSseFallback(sid, seq);
        }
      } catch (err) {
        if (mountedRef.current && sessionSeqRef.current === seq) {
          setStatus('error');
          setErrorMsg(err instanceof Error ? err.message : 'Failed to connect to shell.');
        }
      }
    }, [appendPtyOutputBytes, attachSseFallback, fitAndSync, stopCurrentSession]);

    const closeSearch = useCallback(() => {
      setSearchOpen(false);
      searchRef.current?.clearDecorations();
      termRef.current?.focus();
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => termRef.current?.focus(),
        restart: () => {
          void startSession();
        },
        toggleSearch: () => {
          setSearchOpen((prev) => {
            if (prev) {
              searchRef.current?.clearDecorations();
              termRef.current?.focus();
              return false;
            }
            window.setTimeout(() => {
              searchInputRef.current?.focus();
              searchInputRef.current?.select();
            }, 10);
            return true;
          });
        },
        toggleTheme: () => {
          setTermTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
          termRef.current?.focus();
        },
      }),
      [startSession]
    );

    // Mount xterm.js + single persistent ResizeObserver (never torn down during drag-resize!)
    useEffect(() => {
      mountedRef.current = true;
      const container = containerRef.current;
      if (!container) return;

      const term = new XTerm({
        allowProposedApi: true,
        cursorBlink: true,
        cursorStyle: 'block',
        fontFamily:
          "'JetBrains Mono', 'SF Mono', Menlo, Monaco, Consolas, 'Liberation Mono', monospace",
        fontSize: DEFAULT_FONT_SIZE,
        lineHeight: 1.24,
        scrollback: 10000,
        convertEol: false,
        macOptionIsMeta: true,
        rightClickSelectsWord: true,
        altClickMovesCursor: true,
        minimumContrastRatio: 1,
        theme: DARK_XTERM_THEME,
      });

      const fit = new FitAddon();
      const search = new SearchAddon();
      const unicode11 = new Unicode11Addon();
      const webLinks = new WebLinksAddon();
      term.loadAddon(fit);
      term.loadAddon(search);
      term.loadAddon(unicode11);
      term.loadAddon(webLinks);
      term.unicode.activeVersion = '11';

      term.attachCustomKeyEventHandler((ev) => {
        if (ev.type !== 'keydown') return true;
        const key = ev.key.toLowerCase();

        if (ev.ctrlKey && ev.key === '`') {
          return false;
        }

        if (key === 'f' && ((ev.metaKey && !ev.ctrlKey) || (ev.ctrlKey && ev.shiftKey))) {
          ev.preventDefault();
          setSearchOpen(true);
          window.setTimeout(() => {
            searchInputRef.current?.focus();
            searchInputRef.current?.select();
          }, 10);
          return false;
        }

        if ((ev.metaKey || (ev.ctrlKey && ev.shiftKey)) && (ev.key === '=' || ev.key === '+')) {
          ev.preventDefault();
          setFontSize((prev) => Math.min(MAX_FONT_SIZE, prev + 1));
          return false;
        }
        if ((ev.metaKey || (ev.ctrlKey && ev.shiftKey)) && ev.key === '-') {
          ev.preventDefault();
          setFontSize((prev) => Math.max(MIN_FONT_SIZE, prev - 1));
          return false;
        }
        if (ev.metaKey && !ev.ctrlKey && ev.key === '0') {
          ev.preventDefault();
          setFontSize(DEFAULT_FONT_SIZE);
          return false;
        }

        if (key === 'c' && ((ev.metaKey && !ev.ctrlKey) || (ev.ctrlKey && ev.shiftKey))) {
          if (term.hasSelection()) {
            const text = term.getSelection();
            if (text && navigator.clipboard?.writeText) {
              void navigator.clipboard.writeText(text);
            }
            return false;
          }
          return !ev.metaKey;
        }

        if (key === 'v' && ((ev.metaKey && !ev.ctrlKey) || (ev.ctrlKey && ev.shiftKey))) {
          return false;
        }

        if (key === 'k' && ev.metaKey && !ev.ctrlKey) {
          ev.preventDefault();
          term.clear();
          return false;
        }

        return true;
      });

      term.open(container);
      fit.fit();

      termRef.current = term;
      fitRef.current = fit;
      searchRef.current = search;

      const dataDisposable = term.onData((data) => {
        sendInput(data);
      });
      const titleDisposable = term.onTitleChange((title) => {
        setOscTitle(title.trim());
      });
      const syncScrollPinned = () => {
        const buf = term.buffer.active;
        const vp = container.querySelector<HTMLElement>('.xterm-viewport');
        const domAtBottom = vp
          ? isScrolledNearBottom(vp.scrollTop, vp.clientHeight, vp.scrollHeight, 24)
          : true;
        const bufAtBottom = buf.baseY <= 0 || buf.viewportY >= buf.baseY;
        ptyPinnedRef.current = domAtBottom && bufAtBottom;
      };
      const scrollDisposable = term.onScroll(syncScrollPinned);
      const viewportEl = container.querySelector<HTMLElement>('.xterm-viewport');
      viewportEl?.addEventListener('scroll', syncScrollPinned, { passive: true });

      // Persistent ResizeObserver drives smooth live reflow + TIOCSWINSZ during window drag-resize
      let rafId: number | null = null;
      const scheduleFit = () => {
        if (rafId !== null) return;
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          fitAndSync(false);
        });
      };
      const observer =
        typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleFit) : null;
      observer?.observe(container);

      document.fonts?.ready
        .then(() => {
          if (mountedRef.current) {
            fitAndSync(true);
          }
        })
        .catch(() => {});

      void startSession();

      return () => {
        mountedRef.current = false;
        sessionSeqRef.current += 1;
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        observer?.disconnect();
        viewportEl?.removeEventListener('scroll', syncScrollPinned);
        scrollDisposable.dispose();
        titleDisposable.dispose();
        dataDisposable.dispose();
        void stopCurrentSession();
        term.dispose();
        termRef.current = null;
        fitRef.current = null;
        searchRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      const term = termRef.current;
      if (!term) return;
      term.options.theme = termTheme === 'light' ? LIGHT_XTERM_THEME : DARK_XTERM_THEME;
      term.options.minimumContrastRatio = termTheme === 'light' ? 4.5 : 1;
    }, [termTheme]);

    useEffect(() => {
      const term = termRef.current;
      if (!term) return;
      if (term.options.fontSize !== fontSize) {
        term.options.fontSize = fontSize;
        fitAndSync(false);
      }
    }, [fitAndSync, fontSize]);

    const runSearch = useCallback(
      (direction: 'next' | 'prev', queryOverride?: string) => {
        const q = (queryOverride ?? searchQuery).trim();
        if (!q || !searchRef.current) return;
        if (direction === 'next') {
          searchRef.current.findNext(q);
        } else {
          searchRef.current.findPrevious(q);
        }
      },
      [searchQuery]
    );

    const isLight = termTheme === 'light';

    return (
      <div
        data-testid="debug-pty-panel"
        data-terminal-theme={termTheme}
        data-terminal-transport={transport ?? 'connecting'}
        data-surface="real-terminal"
        className={`relative flex min-h-0 flex-1 flex-col overflow-hidden ${
          isLight ? 'bg-[#ffffff]' : 'bg-[#0e1014]'
        }`}
        onClick={() => termRef.current?.focus()}
      >
        {/* Floating Ghostty-style Find Overlay (only visible on ⌘F) */}
        {searchOpen && (
          <div
            data-testid="pty-search-bar"
            onClick={(e) => e.stopPropagation()}
            className={`absolute right-3 top-2 z-30 flex items-center gap-1 rounded-md border px-2 py-1 text-[11.5px] shadow-lg ${
              isLight
                ? 'border-[#d0d3da] bg-[#f7f7f8] text-[#1f2328]'
                : 'border-[#30363d] bg-[#161b22] text-[#e6edf3]'
            }`}
          >
            <Search className="h-3.5 w-3.5 shrink-0 opacity-60" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              placeholder="Find…"
              aria-label="Find in terminal output"
              onChange={(e) => {
                const next = e.target.value;
                setSearchQuery(next);
                if (next.trim()) {
                  runSearch('next', next);
                } else {
                  searchRef.current?.clearDecorations();
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  runSearch(e.shiftKey ? 'prev' : 'next');
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  closeSearch();
                }
              }}
              className="w-40 bg-transparent placeholder:opacity-50 focus:outline-none"
            />
            <button
              type="button"
              aria-label="Previous match"
              onClick={() => runSearch('prev')}
              className="rounded p-0.5 opacity-70 hover:bg-white/10 hover:opacity-100 cursor-pointer"
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Next match"
              onClick={() => runSearch('next')}
              className="rounded p-0.5 opacity-70 hover:bg-white/10 hover:opacity-100 cursor-pointer"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Close search"
              onClick={closeSearch}
              className="rounded p-0.5 opacity-70 hover:bg-white/10 hover:opacity-100 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="z-20 flex items-center justify-between gap-2 border-b border-[#ff7b72]/35 bg-[#ff7b72]/15 px-3 py-1.5 font-mono-tabular text-[11.5px] text-[#ffa198]">
            <span className="truncate">{errorMsg}</span>
            <button
              type="button"
              onClick={() => void startSession()}
              className="shrink-0 underline hover:opacity-80 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {/* Edge-to-Edge Real xterm.js Canvas */}
        <div
          ref={containerRef}
          data-testid="pty-xterm-container"
          className="owca-xterm-host absolute inset-x-2.5 inset-y-1.5 z-10 overflow-hidden"
        />
      </div>
    );
  }
);
