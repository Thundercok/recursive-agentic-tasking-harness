import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal as XTerm, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import {
  ArrowDown,
  ChevronDown,
  ChevronUp,
  FileText,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Square,
  Sun,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import { createPtyInputQueue, type PtyInputQueue } from '../engine/ptyInputQueue';
import { isScrolledNearBottom } from '../engine/ansiRenderer';
import { AnsiOutputView } from './AnsiOutputView';

interface DebugTerminalPtyProps {
  onNotify?: (msg: string) => void;
  expandedWidth?: boolean;
  onToggleExpandWidth?: () => void;
}

type TerminalThemeMode = 'light' | 'dark';

const WIDTH_PRESETS: Array<{ id: 'auto' | '80' | '100'; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: '80', label: '80c' },
  { id: '100', label: '100c' },
];

const DEFAULT_FONT_SIZE = 13;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 20;
const MAX_ANSI_LOG_CHARS = 180_000;

const LIGHT_XTERM_THEME: ITheme = {
  background: '#faf6ed',
  foreground: '#26201a',
  cursor: '#2f5e43',
  cursorAccent: '#faf6ed',
  selectionBackground: 'rgba(63, 98, 76, 0.22)',
  black: '#2b241d',
  red: '#b43b30',
  green: '#2a6b42',
  yellow: '#9c5f0e',
  blue: '#22598a',
  magenta: '#6f3e8c',
  cyan: '#176b75',
  white: '#5c5246',
  brightBlack: '#75695b',
  brightRed: '#c94538',
  brightGreen: '#317d4d',
  brightYellow: '#b06d14',
  brightBlue: '#2c6ba3',
  brightMagenta: '#844ca6',
  brightCyan: '#1e7e8a',
  brightWhite: '#1f1a15',
};

const DARK_XTERM_THEME: ITheme = {
  background: '#090a0c',
  foreground: '#e6e8ec',
  cursor: '#64d2ff',
  cursorAccent: '#090a0c',
  selectionBackground: 'rgba(100, 210, 255, 0.25)',
  black: '#1a1d24',
  red: '#ff6b6b',
  green: '#8bd47e',
  yellow: '#ffd166',
  blue: '#5dade2',
  magenta: '#d7a6f3',
  cyan: '#5fd7ff',
  white: '#e6e8ec',
  brightBlack: '#6c7382',
  brightRed: '#ff8585',
  brightGreen: '#a8e6a1',
  brightYellow: '#ffe08a',
  brightBlue: '#85c7f2',
  brightMagenta: '#e4bff8',
  brightCyan: '#8ce4ff',
  brightWhite: '#ffffff',
};

function readAppThemeMode(): TerminalThemeMode {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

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

export function DebugTerminalPty({
  onNotify,
  expandedWidth = false,
  onToggleExpandWidth,
}: DebugTerminalPtyProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wsPingRef = useRef<number | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const inputQueueRef = useRef<PtyInputQueue | null>(null);
  const startingRef = useRef(false);
  const userPinnedThemeRef = useRef(false);
  const lastDimsRef = useRef<{ cols: number; rows: number }>({ cols: 100, rows: 30 });
  const textDecoderRef = useRef<TextDecoder | null>(null);
  const ptyPinnedRef = useRef(true);

  const [shellName, setShellName] = useState<string>('shell');
  const [oscTitle, setOscTitle] = useState<string>('');
  const [transport, setTransport] = useState<'ws' | 'sse' | null>(null);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'exited' | 'error'>('connecting');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dims, setDims] = useState<{ cols: number; rows: number }>({ cols: 100, rows: 30 });
  const [widthPreset, setWidthPreset] = useState<'auto' | '80' | '100'>('auto');
  const [fontSize, setFontSize] = useState<number>(DEFAULT_FONT_SIZE);
  const [termTheme, setTermTheme] = useState<TerminalThemeMode>(() => readAppThemeMode());
  const [viewMode, setViewMode] = useState<'pty' | 'ansi'>('pty');
  const [ptyPinned, setPtyPinned] = useState(true);
  const [ansiLog, setAnsiLog] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const appendPtyOutputBytes = useCallback((bytes: Uint8Array) => {
    const term = termRef.current;
    if (term) {
      term.write(bytes, () => {
        if (ptyPinnedRef.current && termRef.current) {
          termRef.current.scrollToBottom();
        }
      });
    }
    if (!textDecoderRef.current) {
      textDecoderRef.current = new TextDecoder('utf-8', { fatal: false });
    }
    const decoded = textDecoderRef.current.decode(bytes, { stream: true });
    if (decoded) {
      setAnsiLog((prev) => {
        const combined = prev + decoded;
        return combined.length > MAX_ANSI_LOG_CHARS
          ? combined.slice(combined.length - MAX_ANSI_LOG_CHARS)
          : combined;
      });
    }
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
        ws.send(JSON.stringify({ t: 'in', d: data }));
        return;
      } catch {
        // Fall through to FIFO HTTP POST queue
      }
    }
    inputQueueRef.current?.enqueue(data);
  }, []);

  const syncResizeToServer = useCallback(async (cols: number, rows: number, force = false) => {
    const prev = lastDimsRef.current;
    if (!force && prev.cols === cols && prev.rows === rows) return;
    lastDimsRef.current = { cols, rows };
    setDims((cur) => (cur.cols === cols && cur.rows === rows ? cur : { cols, rows }));
    const sid = sessionIdRef.current;
    if (!sid) return;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ t: 'resize', cols, rows }));
        return;
      } catch {
        // Fall through to HTTP resize
      }
    }
    try {
      await fetch('/api/debug/terminal/pty/resize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid, cols, rows }),
      });
    } catch {
      // ignore
    }
  }, []);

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
    setTransport(null);
    const sid = sessionIdRef.current;
    sessionIdRef.current = null;
    if (sid) {
      try {
        await fetch('/api/debug/terminal/pty/stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: sid }),
        });
      } catch {
        // ignore
      }
    }
  }, [closeTransports]);

  const attachSseFallback = useCallback((sid: string) => {
    if (sessionIdRef.current !== sid) return;
    const es = new EventSource(
      `/api/debug/terminal/pty/stream?sessionId=${encodeURIComponent(sid)}`
    );
    eventSourceRef.current = es;

    es.addEventListener('meta', () => {
      if (sessionIdRef.current !== sid) return;
      setTransport('sse');
      setStatus('connected');
      termRef.current?.focus();
    });

    es.addEventListener('out', (ev) => {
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
          // EventSource transport error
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
      setStatus('exited');
      termRef.current?.writeln(`\r\n\x1b[90m[shell exited with code ${code}]\x1b[0m`);
    });
  }, []);

  const startSession = useCallback(
    async (presetOverride?: 'auto' | '80' | '100') => {
      if (startingRef.current) return;
      startingRef.current = true;
      setStatus('connecting');
      setErrorMsg(null);
      setOscTitle('');
      setAnsiLog('');
      textDecoderRef.current = new TextDecoder('utf-8', { fatal: false });
      ptyPinnedRef.current = true;
      setPtyPinned(true);

      try {
        await stopCurrentSession();

        const term = termRef.current;
        const fit = fitRef.current;
        let cols = 100;
        let rows = 30;
        const activePreset = presetOverride ?? widthPreset;

        if (term && fit) {
          term.reset();
          fit.fit();
          if (activePreset === 'auto') {
            cols = term.cols;
            rows = term.rows;
          } else {
            cols = Number(activePreset);
            rows = term.rows;
            term.resize(cols, rows);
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

        if (!resp.ok || !payload?.ok || !payload.sessionId) {
          setStatus('error');
          setErrorMsg(payload?.error || `Failed to start shell (${resp.status}).`);
          return;
        }

        const sid = payload.sessionId;
        sessionIdRef.current = sid;
        if (payload.shellName) setShellName(payload.shellName);

        // Prefer full-duplex WebSocket PTY stream for native-grade keystroke latency,
        // seamlessly falling back to SSE + FIFO POST if a proxy blocks WebSocket upgrade.
        if (typeof WebSocket !== 'undefined') {
          let opened = false;
          let fellBack = false;
          const fallbackTimer = window.setTimeout(() => {
            if (!opened && !fellBack && sessionIdRef.current === sid) {
              fellBack = true;
              try {
                ws.close();
              } catch {
                // ignore
              }
              attachSseFallback(sid);
            }
          }, 1800);

          const ws = new WebSocket(buildPtyWsUrl(sid));
          wsRef.current = ws;

          ws.addEventListener('open', () => {
            if (fellBack || sessionIdRef.current !== sid) {
              ws.close();
              return;
            }
            opened = true;
            window.clearTimeout(fallbackTimer);
            setTransport('ws');
            setStatus('connected');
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
                setStatus('exited');
                termRef.current?.writeln(`\r\n\x1b[90m[shell exited with code ${code}]\x1b[0m`);
              }
            } catch {
              // ignore malformed frame
            }
          });

          const triggerFallback = () => {
            window.clearTimeout(fallbackTimer);
            if (!opened && !fellBack && sessionIdRef.current === sid) {
              fellBack = true;
              if (wsRef.current === ws) wsRef.current = null;
              attachSseFallback(sid);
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
          attachSseFallback(sid);
        }
      } catch (err) {
        setStatus('error');
        setErrorMsg(err instanceof Error ? err.message : 'Failed to connect to dev shell.');
      } finally {
        startingRef.current = false;
      }
    },
    [appendPtyOutputBytes, attachSseFallback, stopCurrentSession, widthPreset]
  );

  // Follow global light/dark theme automatically unless the user toggled the terminal's own switch
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      if (!userPinnedThemeRef.current) {
        setTermTheme(readAppThemeMode());
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, []);

  // Initialize xterm emulator with Unicode 11, Search, WebLinks, and Fit addons
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const initialThemeMode = readAppThemeMode();
    const term = new XTerm({
      allowProposedApi: true,
      cursorBlink: true,
      cursorStyle: 'block',
      fontFamily:
        "'JetBrains Mono', 'SF Mono', Menlo, Monaco, Consolas, 'Liberation Mono', monospace",
      fontSize: DEFAULT_FONT_SIZE,
      lineHeight: 1.25,
      scrollback: 10000,
      convertEol: false,
      macOptionIsMeta: true,
      rightClickSelectsWord: true,
      altClickMovesCursor: true,
      minimumContrastRatio: initialThemeMode === 'light' ? 4.5 : 1,
      theme: initialThemeMode === 'light' ? LIGHT_XTERM_THEME : DARK_XTERM_THEME,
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

    // Native terminal emulator keyboard shortcuts (clipboard, clear, find, zoom, drawer toggle)
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true;
      const key = ev.key.toLowerCase();

      // Let Ctrl+` bubble up so App.tsx toggles the Debug Terminal drawer closed
      if (ev.ctrlKey && ev.key === '`') {
        return false;
      }

      // Cmd+F (macOS) or Ctrl+Shift+F opens find-in-terminal overlay
      if (key === 'f' && ((ev.metaKey && !ev.ctrlKey) || (ev.ctrlKey && ev.shiftKey))) {
        ev.preventDefault();
        setSearchOpen(true);
        window.setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 10);
        return false;
      }

      // Cmd/Ctrl + '=' / '-' / '0' zooms terminal font size cleanly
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

      // Cmd+C (macOS) or Ctrl+Shift+C copies selection; plain Ctrl+C sends real SIGINT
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

      // Cmd+V / Ctrl+Shift+V lets native browser paste deliver bracketed paste to xterm
      if (key === 'v' && ((ev.metaKey && !ev.ctrlKey) || (ev.ctrlKey && ev.shiftKey))) {
        return false;
      }

      // Cmd+K clears terminal scrollback like macOS Terminal / iTerm2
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
      const atBottom = domAtBottom && bufAtBottom;
      if (atBottom !== ptyPinnedRef.current) {
        ptyPinnedRef.current = atBottom;
        setPtyPinned(atBottom);
      }
    };
    const scrollDisposable = term.onScroll(syncScrollPinned);
    const viewportEl = container.querySelector<HTMLElement>('.xterm-viewport');
    viewportEl?.addEventListener('scroll', syncScrollPinned, { passive: true });

    void startSession();

    return () => {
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

  // Apply light/dark theme live to xterm without resetting the shell session
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = termTheme === 'light' ? LIGHT_XTERM_THEME : DARK_XTERM_THEME;
    term.options.minimumContrastRatio = termTheme === 'light' ? 4.5 : 1;
  }, [termTheme]);

  // Apply font size changes live and re-fit PTY cols/rows
  useEffect(() => {
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term || !fit) return;
    if (term.options.fontSize !== fontSize) {
      term.options.fontSize = fontSize;
      try {
        fit.fit();
        if (widthPreset !== 'auto') {
          term.resize(Number(widthPreset), term.rows);
        }
        void syncResizeToServer(term.cols, term.rows);
      } catch {
        // ignore before open
      }
    }
  }, [fontSize, syncResizeToServer, widthPreset]);

  // Re-fit & notify PTY whenever container size, widthPreset, or expandedWidth changes
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let rafId: number | null = null;
    const applyFit = () => {
      rafId = null;
      const term = termRef.current;
      const fit = fitRef.current;
      if (!term || !fit) return;
      try {
        fit.fit();
        if (widthPreset !== 'auto') {
          const targetCols = Number(widthPreset);
          if (term.cols !== targetCols) {
            term.resize(targetCols, term.rows);
          }
        }
        void syncResizeToServer(term.cols, term.rows);
      } catch {
        // ignore resize before open
      }
    };

    const scheduleFit = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(applyFit);
    };

    scheduleFit();
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleFit) : null;
    observer?.observe(container);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [expandedWidth, syncResizeToServer, viewMode, widthPreset]);

  const togglePtyPin = useCallback(() => {
    setPtyPinned((prev) => {
      const next = !prev;
      ptyPinnedRef.current = next;
      if (next) {
        termRef.current?.scrollToBottom();
      }
      return next;
    });
  }, []);

  const jumpPtyToBottom = useCallback(() => {
    ptyPinnedRef.current = true;
    setPtyPinned(true);
    termRef.current?.scrollToBottom();
    const vp = containerRef.current?.querySelector<HTMLElement>('.xterm-viewport');
    if (vp) {
      vp.scrollTop = vp.scrollHeight;
    }
    termRef.current?.focus();
  }, []);

  const runSearch = useCallback((direction: 'next' | 'prev', queryOverride?: string) => {
    const q = (queryOverride ?? searchQuery).trim();
    if (!q || !searchRef.current) return;
    if (direction === 'next') {
      searchRef.current.findNext(q);
    } else {
      searchRef.current.findPrevious(q);
    }
  }, [searchQuery]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    searchRef.current?.clearDecorations();
    termRef.current?.focus();
  }, []);

  const canvasBgClass = termTheme === 'light' ? 'bg-[#faf6ed]' : 'bg-[#090a0c]';

  return (
    <div
      data-testid="debug-pty-panel"
      data-terminal-theme={termTheme}
      data-terminal-transport={transport ?? 'connecting'}
      data-terminal-view={viewMode}
      data-scroll-pinned={ptyPinned ? 'true' : 'false'}
      className={`flex min-h-0 flex-1 flex-col overflow-hidden ${canvasBgClass}`}
    >
      {/* Minimal terminal emulator toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-surface)] px-3.5 py-2 font-mono-tabular text-[11px] sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          {status === 'connecting' ? (
            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--accent)]" />
          ) : (
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                status === 'connected'
                  ? 'bg-[var(--ok)]'
                  : status === 'error'
                    ? 'bg-[var(--danger)]'
                    : 'bg-[var(--muted)]'
              }`}
            />
          )}
          <span className="font-medium text-[var(--warn)]">DEV ONLY</span>
          <span aria-hidden="true" className="text-[var(--muted)]">
            ·
          </span>
          <span className="truncate text-[var(--ink)]" data-testid="pty-session-label">
            {oscTitle || shellName}
          </span>
          <span aria-hidden="true" className="text-[var(--muted)]">
            ·
          </span>
          <span className="text-[var(--muted)]" data-testid="pty-dims">
            {dims.cols}×{dims.rows}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Interactive PTY Shell vs Real-Time ANSI-to-HTML Log view */}
          <div
            role="group"
            aria-label="Terminal view mode"
            className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] p-0.5"
          >
            <button
              type="button"
              data-testid="pty-view-shell"
              aria-pressed={viewMode === 'pty'}
              title="Live interactive WebSocket PTY shell"
              onClick={() => {
                setViewMode('pty');
                window.setTimeout(() => {
                  fitRef.current?.fit();
                  termRef.current?.focus();
                }, 20);
              }}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] transition-colors cursor-pointer ${
                viewMode === 'pty'
                  ? 'bg-[var(--sticker)] font-medium text-[var(--ink)]'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              <TerminalIcon className="h-3 w-3" />
              <span>PTY</span>
            </button>
            <button
              type="button"
              data-testid="pty-view-ansi"
              aria-pressed={viewMode === 'ansi'}
              title="Real-time ANSI-to-HTML colored output log with auto-scroll pinning"
              onClick={() => setViewMode('ansi')}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] transition-colors cursor-pointer ${
                viewMode === 'ansi'
                  ? 'bg-[var(--sticker)] font-medium text-[var(--ink)]'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              <FileText className="h-3 w-3" />
              <span>ANSI Log</span>
            </button>
          </div>

          {viewMode === 'pty' && (
            <button
              type="button"
              data-testid="pty-autoscroll-toggle"
              aria-pressed={ptyPinned}
              aria-label={ptyPinned ? 'Auto-scroll pinned (click to pause)' : 'Auto-scroll paused (click to pin)'}
              title={ptyPinned ? 'Auto-scroll pinned to bottom' : 'Auto-scroll paused (click to follow output)'}
              onClick={togglePtyPin}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] transition-colors cursor-pointer ${
                ptyPinned
                  ? 'border-[var(--ok)]/40 bg-[var(--ok)]/15 text-[var(--ok)]'
                  : 'border-[var(--warn)]/45 bg-[var(--warn)]/15 text-[var(--warn)]'
              }`}
            >
              {ptyPinned ? <Pin className="h-2.5 w-2.5" /> : <PinOff className="h-2.5 w-2.5" />}
              <span>{ptyPinned ? 'Pinned' : 'Paused'}</span>
            </button>
          )}

          {/* Light / Dark terminal theme switch */}
          <div
            role="group"
            aria-label="Terminal theme"
            className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] p-0.5"
          >
            <button
              type="button"
              data-testid="pty-theme-light"
              aria-pressed={termTheme === 'light'}
              title="Light linen terminal"
              onClick={() => {
                userPinnedThemeRef.current = true;
                setTermTheme('light');
                termRef.current?.focus();
              }}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] transition-colors cursor-pointer ${
                termTheme === 'light'
                  ? 'bg-[var(--sticker)] font-medium text-[var(--ink)]'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              <Sun className="h-3 w-3" />
              <span>Light</span>
            </button>
            <button
              type="button"
              data-testid="pty-theme-dark"
              aria-pressed={termTheme === 'dark'}
              title="Dark ink terminal"
              onClick={() => {
                userPinnedThemeRef.current = true;
                setTermTheme('dark');
                termRef.current?.focus();
              }}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] transition-colors cursor-pointer ${
                termTheme === 'dark'
                  ? 'bg-[var(--sticker)] font-medium text-[var(--ink)]'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              <Moon className="h-3 w-3" />
              <span>Dark</span>
            </button>
          </div>

          <div
            role="group"
            aria-label="Terminal width preset"
            className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] p-0.5"
          >
            {WIDTH_PRESETS.map((wp) => (
              <button
                key={wp.id}
                type="button"
                data-testid={`pty-width-${wp.id}`}
                onClick={() => setWidthPreset(wp.id)}
                className={`rounded-full px-2 py-0.5 text-[10.5px] transition-colors cursor-pointer ${
                  widthPreset === wp.id
                    ? 'bg-[var(--sticker)] font-medium text-[var(--ink)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                {wp.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            data-testid="pty-search-toggle"
            aria-label="Find in terminal"
            title="Find in terminal (⌘F)"
            onClick={() => {
              if (searchOpen) {
                closeSearch();
              } else {
                setSearchOpen(true);
                window.setTimeout(() => searchInputRef.current?.focus(), 10);
              }
            }}
            className="inline-flex items-center justify-center rounded-full border border-[var(--border)] bg-[var(--sticker)] p-1 text-[var(--ink-secondary)] hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
          >
            <Search className="h-3 w-3" />
          </button>

          {onToggleExpandWidth && (
            <button
              type="button"
              data-testid="pty-expand-width-btn"
              aria-label={expandedWidth ? 'Restore drawer width' : 'Expand full width'}
              title={expandedWidth ? 'Restore drawer width' : 'Expand full width'}
              onClick={() => {
                onToggleExpandWidth();
                window.setTimeout(() => termRef.current?.focus(), 40);
              }}
              className="inline-flex items-center justify-center rounded-full border border-[var(--border)] bg-[var(--sticker)] p-1 text-[var(--ink-secondary)] hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
            >
              {expandedWidth ? (
                <Minimize2 className="h-3 w-3" />
              ) : (
                <Maximize2 className="h-3 w-3" />
              )}
            </button>
          )}

          <button
            type="button"
            data-testid="pty-key-ctrl-c"
            disabled={status !== 'connected'}
            title="Send Ctrl+C"
            onClick={() => {
              sendInput('\x03');
              termRef.current?.focus();
            }}
            className="rounded-full border border-[var(--border)] bg-[var(--sticker)] px-2 py-0.5 text-[10.5px] text-[var(--ink-secondary)] hover:border-[var(--line)] hover:text-[var(--ink)] disabled:opacity-40 cursor-pointer"
          >
            ^C
          </button>

          <button
            type="button"
            data-testid="pty-restart-btn"
            onClick={() => {
              void startSession();
              onNotify?.('Restarted dev shell.');
            }}
            title="Restart shell"
            className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--sticker)] px-2 py-0.5 text-[10.5px] text-[var(--ink-secondary)] hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" />
            <span>Restart</span>
          </button>

          {status === 'connected' && (
            <button
              type="button"
              data-testid="pty-stop-btn"
              onClick={() => {
                void stopCurrentSession();
                setStatus('exited');
              }}
              title="Terminate shell"
              className="inline-flex items-center gap-1 rounded-full border border-[var(--danger)]/40 bg-[var(--danger)]/10 px-2 py-0.5 text-[10.5px] text-[var(--danger)] hover:bg-[var(--danger)]/15 cursor-pointer"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              <span>Stop</span>
            </button>
          )}
        </div>
      </div>

      {/* Find-in-terminal floating bar (⌘F / Ctrl+Shift+F) */}
      {searchOpen && (
        <div
          data-testid="pty-search-bar"
          className="flex items-center gap-1.5 border-b border-[var(--border)] bg-[var(--bg-elevated)] px-3.5 py-1.5 text-[11.5px]"
        >
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            placeholder="Find in terminal scrollback…"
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
            className="min-w-0 flex-1 bg-transparent text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
          />
          <button
            type="button"
            aria-label="Previous match"
            title="Previous match (Shift+Enter)"
            onClick={() => runSearch('prev')}
            className="rounded p-1 text-[var(--ink-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)] cursor-pointer"
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label="Next match"
            title="Next match (Enter)"
            onClick={() => runSearch('next')}
            className="rounded p-1 text-[var(--ink-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)] cursor-pointer"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label="Close search"
            title="Close search (Esc)"
            onClick={closeSearch}
            className="rounded p-1 text-[var(--ink-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="border-b border-[var(--danger)]/30 bg-[var(--danger)]/10 px-4 py-2 font-mono-tabular text-[12px] text-[var(--danger)]">
          {errorMsg}
        </div>
      )}

      {/* Real xterm.js WebSocket PTY shell emulator (stays mounted so live subprocess never disconnects) */}
      <div
        className={`relative min-h-0 flex-1 overflow-hidden p-2.5 transition-colors ${canvasBgClass} ${
          viewMode === 'pty' ? 'block' : 'hidden'
        }`}
        onClick={() => termRef.current?.focus()}
      >
        <div
          ref={containerRef}
          data-testid="pty-xterm-container"
          className="h-full w-full"
        />
        {!ptyPinned && (
          <button
            type="button"
            data-testid="pty-jump-bottom"
            onClick={(e) => {
              e.stopPropagation();
              jumpPtyToBottom();
            }}
            className="absolute bottom-4 right-4 z-10 inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/50 bg-[var(--accent)] px-3 py-1 font-mono-tabular text-[11px] font-medium text-white shadow-md transition-transform hover:scale-[1.03] active:scale-[0.97] cursor-pointer"
          >
            <ArrowDown className="h-3 w-3" />
            <span>Jump to bottom</span>
          </button>
        )}
      </div>

      {/* Real-time ANSI-to-HTML colored stream output view with auto-scroll pinning */}
      {viewMode === 'ansi' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-2.5">
          <AnsiOutputView
            content={ansiLog}
            theme={termTheme}
            label={`Live ANSI stream · ${oscTitle || shellName}`}
            onClear={() => setAnsiLog('')}
            testId="pty-ansi-output"
          />
        </div>
      )}
    </div>
  );
}
