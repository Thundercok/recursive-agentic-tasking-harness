import { useEffect, useMemo, useState } from 'react';
import { refillText, type Tone, type UsagePool } from '../engine/usage';
import { type CliEffort, type CliLane, type CliMode } from '../engine/workGraphCli';
import { TONE_COLOR } from './CellBar';

export type WheelRing = 'model' | 'effort' | 'mode' | 'action';

interface SlotItem {
  id: string;
  key: string;
  label: string;
  sub: string;
  tone: Tone;
  pct: number;
  hasMeter: boolean;
  empty?: boolean;
  active?: boolean;
  /** Grid placement on a 3x3 cross around center (row, col: 0..2). */
  row: number;
  col: number;
}

const RINGS: readonly WheelRing[] = ['model', 'effort', 'mode', 'action'];
const CARD_W = 114;
const CARD_H = 48;
const GAP = 8;
const GRID_W = CARD_W * 3 + GAP * 2;
const GRID_H = CARD_H * 3 + GAP * 2;

interface WeaponWheelProps {
  open: boolean;
  anchor?: { x: number; y: number } | null;
  selectedAgent: CliLane;
  selectedMode: CliMode;
  selectedEffort: CliEffort;
  pools: readonly UsagePool[] | null;
  onSelectAgent: (agent: CliLane) => void;
  onSelectMode: (mode: CliMode) => void;
  onSelectEffort: (effort: CliEffort) => void;
  onUntangle: () => void;
  onAutoGroup: () => void;
  onSyncQuota: () => void;
  onFitView: () => void;
  onClose: () => void;
  onOpenControls: (tab: 'session' | 'routing' | 'diagnostics' | 'console') => void;
}

/**
 * Halo / Blender D-Pad Cross Menu anchored at the cursor.
 * Pure 3x3 CSS grid: every card has identical size, crisp horizontal text, and zero overlap.
 */
export function WeaponWheel({
  open,
  anchor,
  selectedAgent,
  selectedMode,
  selectedEffort,
  pools,
  onSelectAgent,
  onSelectMode,
  onSelectEffort,
  onUntangle,
  onAutoGroup,
  onSyncQuota,
  onFitView,
  onClose,
  onOpenControls,
}: WeaponWheelProps) {
  const [ring, setRing] = useState<WheelRing>('model');
  const [activeId, setActiveId] = useState<string | null>(null);

  const now = new Date();
  const items: SlotItem[] = useMemo(() => {
    if (ring === 'effort') {
      return [
        { id: 'low', key: '1', label: 'Low', sub: 'Fastest', tone: 'unknown', pct: 0, hasMeter: false, active: selectedEffort === 'low', row: 0, col: 1 },
        { id: 'medium', key: '2', label: 'Med', sub: 'Balanced', tone: 'unknown', pct: 0, hasMeter: false, active: selectedEffort === 'medium', row: 1, col: 2 },
        { id: 'high', key: '3', label: 'High', sub: 'Deep', tone: 'unknown', pct: 0, hasMeter: false, active: selectedEffort === 'high', row: 2, col: 1 },
        { id: 'xhigh', key: '4', label: 'XHigh', sub: 'Hard', tone: 'unknown', pct: 0, hasMeter: false, active: selectedEffort === 'xhigh', row: 1, col: 0 },
        { id: 'max', key: '5', label: 'Max', sub: 'All out', tone: 'unknown', pct: 0, hasMeter: false, active: selectedEffort === 'max', row: 0, col: 2 },
      ];
    }
    if (ring === 'mode') {
      return [
        { id: 'build', key: '1', label: 'Build', sub: 'Edit & run', tone: 'unknown', pct: 0, hasMeter: false, active: selectedMode === 'build', row: 0, col: 1 },
        { id: 'plan', key: '2', label: 'Plan', sub: 'Read-only', tone: 'unknown', pct: 0, hasMeter: false, active: selectedMode === 'plan', row: 1, col: 2 },
        { id: 'architect', key: '3', label: 'Architect', sub: 'Read-only', tone: 'unknown', pct: 0, hasMeter: false, active: selectedMode === 'architect', row: 2, col: 1 },
        { id: 'ask', key: '4', label: 'Ask', sub: 'Read-only', tone: 'unknown', pct: 0, hasMeter: false, active: selectedMode === 'ask', row: 1, col: 0 },
      ];
    }
    if (ring === 'action') {
      return [
        { id: 'untangle', key: '1', label: 'Untangle', sub: 'Chat', tone: 'unknown', pct: 0, hasMeter: false, row: 0, col: 1 },
        { id: 'autogroup', key: '2', label: 'Group', sub: 'By folder', tone: 'unknown', pct: 0, hasMeter: false, row: 0, col: 2 },
        { id: 'sync', key: '3', label: 'Sync', sub: 'Quota', tone: 'unknown', pct: 0, hasMeter: false, row: 1, col: 2 },
        { id: 'fit', key: '4', label: 'Fit', sub: 'Graph', tone: 'unknown', pct: 0, hasMeter: false, row: 2, col: 2 },
        { id: 'race', key: '5', label: 'Race', sub: 'A vs B', tone: 'unknown', pct: 0, hasMeter: false, row: 2, col: 1 },
        { id: 'status', key: '6', label: 'Status', sub: 'Health', tone: 'unknown', pct: 0, hasMeter: false, row: 2, col: 0 },
        { id: 'console', key: '7', label: 'Console', sub: 'Slash', tone: 'unknown', pct: 0, hasMeter: false, row: 1, col: 0 },
        { id: 'session', key: '8', label: 'Session', sub: 'Diet', tone: 'unknown', pct: 0, hasMeter: false, row: 0, col: 0 },
      ];
    }

    const modelMeta = (pool: string | undefined, infinite?: boolean) => {
      if (infinite) return { sub: '∞ · local', tone: 'ok' as Tone, pct: 100, hasMeter: true, empty: false };
      if (!pool) return { sub: 'auto', tone: 'unknown' as Tone, pct: 0, hasMeter: false, empty: false };
      const p = pools?.find((x) => x.pool === pool);
      if (!p || p.nowPct === null) return { sub: '—', tone: 'unknown' as Tone, pct: 0, hasMeter: false, empty: false };
      if (p.status === 'blocked' || p.nowPct <= 0) {
        const back = p.refillAt ? ` · ${refillText(p.refillAt, now)}` : '';
        return { sub: `0%${back}`, tone: 'empty' as Tone, pct: 0, hasMeter: true, empty: true };
      }
      const low = p.nowPct < 15 || (p.nowTurns !== null && p.nowTurns <= 10);
      return { sub: `${Math.round(p.nowPct)}%`, tone: (low ? 'low' : 'ok') as Tone, pct: Math.max(0, Math.min(100, p.nowPct)), hasMeter: true, empty: false };
    };

    return [
      { id: 'claude', key: '1', label: 'Claude', ...modelMeta('claude'), active: selectedAgent === 'claude', row: 0, col: 1 },
      { id: 'agy-gemini', key: '2', label: 'Gemini', ...modelMeta('agy-gemini'), active: selectedAgent === 'agy-gemini', row: 1, col: 2 },
      { id: 'agy-claude', key: '3', label: 'AGY Claude', ...modelMeta('agy-claude'), active: selectedAgent === 'agy-claude', row: 2, col: 1 },
      { id: 'auto', key: '4', label: 'Auto', ...modelMeta(undefined), active: selectedAgent === 'auto', row: 1, col: 0 },
      { id: 'ollama', key: '5', label: 'Local', ...modelMeta(undefined, true), active: selectedAgent === 'ollama', row: 0, col: 2 },
    ];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ring, pools, selectedAgent, selectedMode, selectedEffort]);

  const center = useMemo(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const rawX = anchor?.x ?? vw / 2;
    const rawY = anchor?.y ?? vh / 2;
    return {
      x: Math.max(GRID_W / 2 + 12, Math.min(vw - GRID_W / 2 - 12, rawX)),
      y: Math.max(GRID_H / 2 + 12, Math.min(vh - GRID_H / 2 - 12, rawY)),
    };
  }, [anchor]);

  const runChoice = (choice: SlotItem | undefined) => {
    if (!choice) {
      onClose();
      return;
    }
    if (ring === 'model') onSelectAgent(choice.id as CliLane);
    else if (ring === 'effort') onSelectEffort(choice.id as CliEffort);
    else if (ring === 'mode') onSelectMode(choice.id as CliMode);
    else if (choice.id === 'untangle') onUntangle();
    else if (choice.id === 'autogroup') onAutoGroup();
    else if (choice.id === 'sync') onSyncQuota();
    else if (choice.id === 'fit') onFitView();
    else if (choice.id === 'race') onOpenControls('routing');
    else if (choice.id === 'status') onOpenControls('diagnostics');
    else if (choice.id === 'console') onOpenControls('console');
    else if (choice.id === 'session') onOpenControls('session');
    onClose();
  };

  useEffect(() => {
    if (!open) {
      setActiveId(null);
      setRing('model');
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'q' || e.key === 'Q' || e.key === '`') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        setRing((r) => RINGS[(RINGS.indexOf(r) + (e.shiftKey ? -1 : 1) + RINGS.length) % RINGS.length]);
        setActiveId(null);
        return;
      }
      if (e.key === 'Enter' && activeId) {
        e.preventDefault();
        runChoice(items.find((x) => x.id === activeId));
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const hit = items.find((s) => s.key === e.key);
      if (hit) {
        e.preventDefault();
        runChoice(hit);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeId, ring, items]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-label="Quick D-pad menu"
      data-testid="weapon-wheel"
      className="fixed inset-0 z-50 select-none bg-[var(--bg)]/60"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="fixed grid"
        style={{
          left: center.x - GRID_W / 2,
          top: center.y - GRID_H / 2,
          width: GRID_W,
          height: GRID_H,
          gridTemplateColumns: `repeat(3, ${CARD_W}px)`,
          gridTemplateRows: `repeat(3, ${CARD_H}px)`,
          gap: `${GAP}px`,
        }}
      >
        {/* Center hub card — click or press Tab to cycle ring */}
        <button
          type="button"
          onClick={() => {
            setRing((r) => RINGS[(RINGS.indexOf(r) + 1) % RINGS.length]);
            setActiveId(null);
          }}
          style={{ gridRow: 2, gridColumn: 2 }}
          className="flex flex-col items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--bg)] shadow-md hover:border-[var(--ink-secondary)] cursor-pointer"
        >
          <div className="mb-0.5 flex items-center gap-1">
            {RINGS.map((r) => (
              <span
                key={r}
                className="h-1 w-1 rounded-full"
                style={{ backgroundColor: ring === r ? 'var(--ink)' : 'var(--border)' }}
              />
            ))}
          </div>
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink)]">
            {ring === 'model' ? 'agent' : ring}
          </span>
          <span className="font-mono text-[11px] text-[var(--muted)]">Tab · next</span>
        </button>

        {/* Cross D-Pad cards */}
        {items.map((item) => {
          const isHovered = activeId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`wheel-slot-${item.id}`}
              onMouseEnter={() => setActiveId(item.id)}
              onMouseLeave={() => setActiveId((cur) => (cur === item.id ? null : cur))}
              onClick={() => runChoice(item)}
              style={{ gridRow: item.row + 1, gridColumn: item.col + 1 }}
              className={`relative flex flex-col justify-center overflow-hidden rounded-[10px] border px-2.5 text-left backdrop-blur-md transition-colors cursor-pointer ${
                isHovered
                  ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)] shadow-lg'
                  : item.active
                    ? 'border-[var(--accent)] bg-[var(--bg)] text-[var(--ink)] shadow-sm'
                    : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] shadow-sm hover:border-[var(--ink-secondary)]'
              } ${item.empty && !isHovered ? '!border-dashed !text-[var(--muted)]' : ''}`}
            >
              <div className="flex items-baseline justify-between gap-1">
                <span className="truncate text-[12.5px] font-semibold leading-tight">
                  {item.label}
                </span>
                <span
                  className="shrink-0 font-mono text-[11px] leading-none"
                  style={{ opacity: isHovered ? 0.6 : 0.45 }}
                >
                  {item.key}
                </span>
              </div>
              <span
                className="truncate font-mono text-[11px] tabular-nums leading-tight"
                style={{
                  color: isHovered
                    ? 'inherit'
                    : item.tone === 'empty' || item.tone === 'low'
                      ? TONE_COLOR[item.tone]
                      : 'var(--muted)',
                  opacity: isHovered ? 0.78 : 1,
                }}
              >
                {item.sub}
              </span>

              {item.hasMeter && (
                <span className="absolute inset-x-0 bottom-0 h-[3px] bg-[var(--border)]/45" aria-hidden="true">
                  <span
                    className="block h-full transition-all"
                    style={{
                      width: `${item.pct}%`,
                      backgroundColor: isHovered ? 'var(--bg)' : TONE_COLOR[item.tone],
                      opacity: isHovered ? 0.75 : 1,
                    }}
                  />
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
