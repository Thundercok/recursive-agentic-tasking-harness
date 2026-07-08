import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Maximize2,
  Minimize2,
  Moon,
  PanelBottom,
  PictureInPicture2,
  RotateCw,
  Search,
  Sun,
} from 'lucide-react';
import {
  DebugTerminalPty,
  type DebugTerminalPtyHandle,
  type TerminalWindowMetrics,
} from './DebugTerminalPty';

interface DebugTerminalDrawerProps {
  open: boolean;
  onClose: () => void;
  onNotify?: (msg: string) => void;
}

type WindowMode = 'float' | 'dock-bottom' | 'maximized';
type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const STORAGE_RECT_KEY = 'agent_p_terminal_window_v2';
const MIN_WIDTH = 340;
const MIN_HEIGHT = 200;
const VIEWPORT_MARGIN = 8;

// Exact non-canvas chrome: 2px border + 20px horizontal canvas padding; 2px border + 32px titlebar + 12px vertical padding
const CHROME_WIDTH_PX = 24;
const CHROME_HEIGHT_PX = 48;

const WINDOW_SIZE_PRESETS: Array<{ id: string; label: string; cols: number; rows: number }> = [
  { id: '80x24', label: '80×24', cols: 80, rows: 24 },
  { id: '100x30', label: '100×30', cols: 100, rows: 30 },
  { id: '120x36', label: '120×36', cols: 120, rows: 36 },
  { id: '140x42', label: '140×42', cols: 140, rows: 42 },
  { id: '160x48', label: '160×48', cols: 160, rows: 48 },
];

function getViewportSize() {
  if (typeof window === 'undefined') return { vw: 1440, vh: 900 };
  return { vw: window.innerWidth, vh: window.innerHeight };
}

function clampRect(rect: WindowRect): WindowRect {
  const { vw, vh } = getViewportSize();
  const maxW = Math.max(MIN_WIDTH, vw - VIEWPORT_MARGIN * 2);
  const maxH = Math.max(MIN_HEIGHT, vh - VIEWPORT_MARGIN * 2);
  const width = Math.min(maxW, Math.max(MIN_WIDTH, Math.round(rect.width)));
  const height = Math.min(maxH, Math.max(MIN_HEIGHT, Math.round(rect.height)));
  const x = Math.min(
    Math.max(VIEWPORT_MARGIN, Math.round(rect.x)),
    Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN)
  );
  const y = Math.min(
    Math.max(VIEWPORT_MARGIN, Math.round(rect.y)),
    Math.max(VIEWPORT_MARGIN, vh - height - VIEWPORT_MARGIN)
  );
  return { x, y, width, height };
}

function loadInitialRect(): WindowRect {
  const { vw, vh } = getViewportSize();
  const defaultW = Math.min(820, Math.max(MIN_WIDTH, vw - 64));
  const defaultH = Math.min(520, Math.max(MIN_HEIGHT, vh - 96));
  const fallback: WindowRect = {
    x: Math.round((vw - defaultW) / 2),
    y: Math.round((vh - defaultH) / 2),
    width: defaultW,
    height: defaultH,
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_RECT_KEY);
    if (!raw) return clampRect(fallback);
    const parsed = JSON.parse(raw) as Partial<WindowRect>;
    if (
      typeof parsed.x === 'number' &&
      typeof parsed.y === 'number' &&
      typeof parsed.width === 'number' &&
      typeof parsed.height === 'number'
    ) {
      return clampRect({
        x: parsed.x,
        y: parsed.y,
        width: parsed.width,
        height: parsed.height,
      });
    }
  } catch {
    // ignore storage errors
  }
  return clampRect(fallback);
}

/**
 * Native-grade floating, draggable, 8-edge resizable desktop terminal window.
 * Single minimal 32px OS titlebar + edge-to-edge xterm.js PTY canvas with live cols×rows sizing.
 */
export function DebugTerminalDrawer({ open, onClose, onNotify }: DebugTerminalDrawerProps) {
  const ptyRef = useRef<DebugTerminalPtyHandle | null>(null);
  const sizeMenuRef = useRef<HTMLDivElement | null>(null);

  const [rect, setRect] = useState<WindowRect>(() => loadInitialRect());
  const [windowMode, setWindowMode] = useState<WindowMode>('float');
  const [dockHeight, setDockHeight] = useState<number>(360);
  const [isInteracting, setIsInteracting] = useState(false);
  const [sizeMenuOpen, setSizeMenuOpen] = useState(false);
  const [customCols, setCustomCols] = useState('100');
  const [customRows, setCustomRows] = useState('30');
  const [metrics, setMetrics] = useState<TerminalWindowMetrics>({
    cols: 100,
    rows: 30,
    cellWidth: 7.8,
    cellHeight: 17,
    fontSize: 13,
    shellLabel: 'bash',
    termTheme: 'dark',
    status: 'connecting',
    transport: null,
  });

  const rectRef = useRef(rect);
  rectRef.current = rect;

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_RECT_KEY, JSON.stringify(rect));
    } catch {
      // ignore
    }
  }, [rect]);

  useEffect(() => {
    const onResize = () => {
      setRect((prev) => clampRect(prev));
      setDockHeight((prev) => {
        const { vh } = getViewportSize();
        return Math.min(Math.max(200, prev), Math.max(240, vh - 64));
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!sizeMenuOpen) return;
    setCustomCols(String(metrics.cols));
    setCustomRows(String(metrics.rows));
    const onDown = (ev: MouseEvent) => {
      if (sizeMenuRef.current && !sizeMenuRef.current.contains(ev.target as Node)) {
        setSizeMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [metrics.cols, metrics.rows, sizeMenuOpen]);

  const applyColsRowsPreset = useCallback(
    (cols: number, rows: number) => {
      const safeCols = Math.max(20, Math.min(320, Math.round(cols)));
      const safeRows = Math.max(6, Math.min(120, Math.round(rows)));
      const { vw, vh } = getViewportSize();
      const targetW = Math.ceil(safeCols * metrics.cellWidth + CHROME_WIDTH_PX);
      const targetH = Math.ceil(safeRows * metrics.cellHeight + CHROME_HEIGHT_PX);
      const next = clampRect({
        x: Math.round((vw - Math.min(targetW, vw - VIEWPORT_MARGIN * 2)) / 2),
        y: Math.round((vh - Math.min(targetH, vh - VIEWPORT_MARGIN * 2)) / 2),
        width: targetW,
        height: targetH,
      });
      setWindowMode('float');
      setRect(next);
      setSizeMenuOpen(false);
      window.setTimeout(() => ptyRef.current?.focus(), 20);
    },
    [metrics.cellHeight, metrics.cellWidth]
  );

  const handleApplyCustomSize = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      const c = Number(customCols);
      const r = Number(customRows);
      if (Number.isFinite(c) && Number.isFinite(r) && c >= 20 && r >= 6) {
        applyColsRowsPreset(c, r);
      }
    },
    [applyColsRowsPreset, customCols, customRows]
  );

  const toggleMaximize = useCallback(() => {
    setWindowMode((prev) => (prev === 'maximized' ? 'float' : 'maximized'));
    window.setTimeout(() => ptyRef.current?.focus(), 20);
  }, []);

  const toggleDockBottom = useCallback(() => {
    setWindowMode((prev) => (prev === 'dock-bottom' ? 'float' : 'dock-bottom'));
    window.setTimeout(() => ptyRef.current?.focus(), 20);
  }, []);

  const handleTitlebarPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest('button, input, select, form')) return;
      e.preventDefault();

      const startX = e.clientX;
      const startY = e.clientY;
      let startRect = rectRef.current;

      if (windowMode !== 'float') {
        const { vw } = getViewportSize();
        const detachedX = Math.max(
          VIEWPORT_MARGIN,
          Math.min(vw - startRect.width - VIEWPORT_MARGIN, Math.round(startX - startRect.width / 2))
        );
        startRect = {
          ...startRect,
          x: detachedX,
          y: Math.max(VIEWPORT_MARGIN, Math.round(startY - 16)),
        };
        setWindowMode('float');
        setRect(startRect);
      }

      setIsInteracting(true);
      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        setRect(
          clampRect({
            ...startRect,
            x: startRect.x + dx,
            y: startRect.y + dy,
          })
        );
      };
      const onUp = () => {
        setIsInteracting(false);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        ptyRef.current?.focus();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [windowMode]
  );

  const startResize = useCallback(
    (dir: ResizeDir) => (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const startX = e.clientX;
      const startY = e.clientY;
      const startRect = rectRef.current;
      const startDockH = dockHeight;

      setIsInteracting(true);

      const onMove = (ev: PointerEvent) => {
        const { vw, vh } = getViewportSize();
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;

        if (windowMode === 'dock-bottom') {
          const nextH = Math.min(Math.max(200, startDockH - dy), Math.max(240, vh - 48));
          setDockHeight(Math.round(nextH));
          return;
        }

        let { x, y, width, height } = startRect;
        const right = startRect.x + startRect.width;
        const bottom = startRect.y + startRect.height;

        if (dir.includes('e')) {
          width = Math.min(vw - startRect.x - VIEWPORT_MARGIN, Math.max(MIN_WIDTH, startRect.width + dx));
        }
        if (dir.includes('s')) {
          height = Math.min(vh - startRect.y - VIEWPORT_MARGIN, Math.max(MIN_HEIGHT, startRect.height + dy));
        }
        if (dir.includes('w')) {
          const clampedX = Math.max(VIEWPORT_MARGIN, Math.min(right - MIN_WIDTH, startRect.x + dx));
          x = clampedX;
          width = right - clampedX;
        }
        if (dir.includes('n')) {
          const clampedY = Math.max(VIEWPORT_MARGIN, Math.min(bottom - MIN_HEIGHT, startRect.y + dy));
          y = clampedY;
          height = bottom - clampedY;
        }

        setRect({
          x: Math.round(x),
          y: Math.round(y),
          width: Math.round(width),
          height: Math.round(height),
        });
      };

      const onUp = () => {
        setIsInteracting(false);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        ptyRef.current?.focus();
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [dockHeight, windowMode]
  );

  if (!open) return null;

  const windowStyle =
    windowMode === 'maximized'
      ? { left: 6, top: 6, width: 'calc(100vw - 12px)', height: 'calc(100vh - 12px)' }
      : windowMode === 'dock-bottom'
        ? { left: 6, bottom: 6, width: 'calc(100vw - 12px)', height: `${dockHeight}px` }
        : { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` };

  const isLight = metrics.termTheme === 'light';
  const iconBtn = isLight
    ? 'inline-flex h-6 w-6 items-center justify-center rounded text-[#4a4e57] hover:bg-black/8 hover:text-[#111317] transition-colors cursor-pointer'
    : 'inline-flex h-6 w-6 items-center justify-center rounded text-[#8b929e] hover:bg-white/10 hover:text-[#eef2f6] transition-colors cursor-pointer';

  return (
    <div
      className="pointer-events-none fixed inset-0 z-50"
      role="dialog"
      aria-modal="false"
      aria-label="Terminal"
    >
      <aside
        data-testid="debug-terminal-drawer"
        data-window-mode={windowMode}
        style={windowStyle}
        className={`owca-term-window ${
          isLight ? 'owca-term-window--light' : ''
        } pointer-events-auto fixed flex flex-col overflow-hidden ${
          isInteracting ? 'select-none' : ''
        }`}
      >
        {/* 8-edge / corner native window resize hit zones */}
        {windowMode === 'float' && (
          <>
            <div onPointerDown={startResize('n')} aria-hidden="true" className="absolute inset-x-3 top-0 z-30 h-1.5 cursor-ns-resize" />
            <div onPointerDown={startResize('s')} aria-hidden="true" className="absolute inset-x-3 bottom-0 z-30 h-1.5 cursor-ns-resize" />
            <div onPointerDown={startResize('w')} aria-hidden="true" className="absolute inset-y-3 left-0 z-30 w-1.5 cursor-ew-resize" />
            <div onPointerDown={startResize('e')} aria-hidden="true" className="absolute inset-y-3 right-0 z-30 w-1.5 cursor-ew-resize" />
            <div onPointerDown={startResize('nw')} aria-hidden="true" className="absolute left-0 top-0 z-30 h-3.5 w-3.5 cursor-nwse-resize" />
            <div onPointerDown={startResize('ne')} aria-hidden="true" className="absolute right-0 top-0 z-30 h-3.5 w-3.5 cursor-nesw-resize" />
            <div onPointerDown={startResize('sw')} aria-hidden="true" className="absolute bottom-0 left-0 z-30 h-3.5 w-3.5 cursor-nesw-resize" />
            <div
              onPointerDown={startResize('se')}
              data-testid="terminal-resize-handle-se"
              title="Drag to resize"
              className="absolute bottom-0 right-0 z-30 h-4 w-4 cursor-nwse-resize"
            />
          </>
        )}

        {windowMode === 'dock-bottom' && (
          <div
            onPointerDown={startResize('n')}
            title="Drag to resize height"
            className="absolute inset-x-0 top-0 z-30 h-2 cursor-ns-resize"
          />
        )}

        {/* Single Slim Native Terminal Titlebar (32px) */}
        <div
          onPointerDown={handleTitlebarPointerDown}
          onDoubleClick={toggleMaximize}
          className="owca-term-titlebar relative flex h-8 shrink-0 cursor-default items-center justify-between gap-2 px-3 select-none"
        >
          {/* Left: Clean Native Window Controls */}
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Terminal"
              title="Close (Ctrl+`)"
              className="owca-term-traffic owca-term-traffic--close cursor-pointer"
            />
            <button
              type="button"
              onClick={toggleDockBottom}
              aria-label={windowMode === 'dock-bottom' ? 'Float window' : 'Dock to bottom'}
              title={windowMode === 'dock-bottom' ? 'Float window' : 'Dock to bottom'}
              className="owca-term-traffic owca-term-traffic--compact cursor-pointer"
            />
            <button
              type="button"
              onClick={toggleMaximize}
              aria-label={windowMode === 'maximized' ? 'Restore window' : 'Maximize window'}
              title={windowMode === 'maximized' ? 'Restore window' : 'Maximize window'}
              className="owca-term-traffic owca-term-traffic--max cursor-pointer"
            />
          </div>

          {/* Center: Authentic Native Terminal Title + Clickable cols×rows Size Menu */}
          <div ref={sizeMenuRef} className="relative flex min-w-0 flex-1 items-center justify-center">
            <button
              type="button"
              data-testid="pty-dims"
              onClick={() => setSizeMenuOpen((v) => !v)}
              title="Click to pick exact terminal columns × rows"
              className={`inline-flex max-w-full items-center gap-1.5 rounded px-2 py-0.5 font-mono-tabular text-[11.5px] transition-colors cursor-pointer ${
                isLight
                  ? 'text-[#23262d] hover:bg-black/6'
                  : 'text-[#c9d1d9] hover:bg-white/8'
              }`}
            >
              <span className="truncate font-medium" data-testid="pty-session-label">
                {metrics.shellLabel}
              </span>
              <span className="opacity-45">—</span>
              <span className="shrink-0 opacity-85">
                {metrics.cols}×{metrics.rows}
              </span>
            </button>

            {sizeMenuOpen && (
              <div
                className={`absolute top-8 z-50 w-56 rounded-lg border p-2.5 shadow-2xl ${
                  isLight
                    ? 'border-[#d0d3da] bg-[#f7f7f8] text-[#1f2329]'
                    : 'border-[#2b303a] bg-[#181b20] text-[#dce2ea]'
                }`}
              >
                <div className="mb-1.5 text-[10.5px] font-medium opacity-65">
                  Window Size (cols × rows)
                </div>
                <div className="mb-2 grid grid-cols-3 gap-1 font-mono-tabular text-[11px]">
                  {WINDOW_SIZE_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`terminal-window-preset-${preset.id}`}
                      onClick={() => applyColsRowsPreset(preset.cols, preset.rows)}
                      className={`rounded px-1.5 py-1 text-center transition-colors cursor-pointer ${
                        Math.abs(metrics.cols - preset.cols) <= 1 &&
                        Math.abs(metrics.rows - preset.rows) <= 1
                          ? isLight
                            ? 'bg-[#1f2329] text-white'
                            : 'bg-[#2f3642] text-white'
                          : isLight
                            ? 'bg-black/5 hover:bg-black/10'
                            : 'bg-white/6 hover:bg-white/12'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <form onSubmit={handleApplyCustomSize} className="flex items-center gap-1.5 font-mono-tabular text-[11px]">
                  <input
                    type="number"
                    min={20}
                    max={320}
                    value={customCols}
                    onChange={(e) => setCustomCols(e.target.value)}
                    aria-label="Columns"
                    className={`w-16 rounded border px-1.5 py-1 text-center focus:outline-none ${
                      isLight
                        ? 'border-[#c5c9d2] bg-white text-[#111317]'
                        : 'border-[#303642] bg-[#0e1014] text-[#eef2f6]'
                    }`}
                  />
                  <span className="opacity-50">×</span>
                  <input
                    type="number"
                    min={6}
                    max={120}
                    value={customRows}
                    onChange={(e) => setCustomRows(e.target.value)}
                    aria-label="Rows"
                    className={`w-14 rounded border px-1.5 py-1 text-center focus:outline-none ${
                      isLight
                        ? 'border-[#c5c9d2] bg-white text-[#111317]'
                        : 'border-[#303642] bg-[#0e1014] text-[#eef2f6]'
                    }`}
                  />
                  <button
                    type="submit"
                    className={`ml-auto rounded px-2 py-1 font-medium cursor-pointer ${
                      isLight
                        ? 'bg-[#1f2329] text-white hover:bg-[#313740]'
                        : 'bg-[#2f3642] text-white hover:bg-[#3e4756]'
                    }`}
                  >
                    Set
                  </button>
                </form>
              </div>
            )}
          </div>

          {/* Right: Quiet Minimal Native Actions Only */}
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              data-testid="pty-search-toggle"
              onClick={() => ptyRef.current?.toggleSearch()}
              aria-label="Find in terminal"
              title="Find (⌘F)"
              className={iconBtn}
            >
              <Search className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid={isLight ? 'pty-theme-dark' : 'pty-theme-light'}
              onClick={() => ptyRef.current?.toggleTheme()}
              aria-label={isLight ? 'Dark terminal' : 'Light terminal'}
              title={isLight ? 'Dark terminal' : 'Light terminal'}
              className={iconBtn}
            >
              {isLight ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              data-testid="pty-restart-btn"
              onClick={() => {
                ptyRef.current?.restart();
                onNotify?.('Restarted shell.');
              }}
              aria-label="Restart shell"
              title="Restart shell"
              className={iconBtn}
            >
              <RotateCw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="terminal-dock-toggle"
              onClick={toggleDockBottom}
              aria-label={windowMode === 'dock-bottom' ? 'Float window' : 'Dock bottom'}
              title={windowMode === 'dock-bottom' ? 'Float window' : 'Dock bottom'}
              className={iconBtn}
            >
              {windowMode === 'dock-bottom' ? (
                <PictureInPicture2 className="h-3.5 w-3.5" />
              ) : (
                <PanelBottom className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              data-testid="pty-expand-width-btn"
              onClick={toggleMaximize}
              aria-label={windowMode === 'maximized' ? 'Restore window' : 'Maximize window'}
              title={windowMode === 'maximized' ? 'Restore window' : 'Maximize window'}
              className={iconBtn}
            >
              {windowMode === 'maximized' ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Pure Edge-to-Edge Real PTY Viewport */}
        <div
          data-testid="debug-terminal-panel"
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <DebugTerminalPty
            ref={ptyRef}
            onMetricsChange={setMetrics}
          />
        </div>
      </aside>
    </div>
  );
}
