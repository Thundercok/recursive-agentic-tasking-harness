import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { ESCAPE_PRIORITY } from '../engine/escapeStack';
import { useEscapeLayer } from '../hooks/useEscapeLayer';

export interface ContextMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  danger?: boolean;
  dividerBefore?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export interface ContextMenuState {
  x: number;
  y: number;
  header?: string;
  items: ContextMenuItem[];
}

interface ContextMenuProps {
  menu: ContextMenuState | null;
  onClose: () => void;
}

/** Crisp native-feeling right-click context menu clamped to viewport bounds. */
export const ContextMenu = memo(function ContextMenu({ menu, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [focusIdx, setFocusIdx] = useState(0);

  useEffect(() => {
    setFocusIdx(0);
  }, [menu]);

  const pos = useMemo(() => {
    if (!menu) return { left: 0, top: 0 };
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const estW = 200;
    const estH = menu.items.length * 32 + (menu.header ? 28 : 12);
    return {
      left: Math.max(8, Math.min(vw - estW - 8, menu.x)),
      top: Math.max(8, Math.min(vh - estH - 8, menu.y)),
    };
  }, [menu]);

  useEscapeLayer(Boolean(menu), ESCAPE_PRIORITY.contextMenu, onClose);

  useEffect(() => {
    if (!menu) return;
    const enabled = menu.items
      .map((item, idx) => (!item.disabled ? idx : -1))
      .filter((i) => i >= 0);

    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' && enabled.length > 0) {
        e.preventDefault();
        const cur = enabled.indexOf(focusIdx);
        setFocusIdx(enabled[(cur + 1) % enabled.length]);
        return;
      }
      if (e.key === 'ArrowUp' && enabled.length > 0) {
        e.preventDefault();
        const cur = enabled.indexOf(focusIdx);
        setFocusIdx(enabled[(cur - 1 + enabled.length) % enabled.length]);
        return;
      }
      if (e.key === 'Enter' && menu.items[focusIdx] && !menu.items[focusIdx].disabled) {
        e.preventDefault();
        const chosen = menu.items[focusIdx];
        onClose();
        chosen.onSelect();
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu, focusIdx, onClose]);

  if (!menu) return null;

  return (
    <div
      ref={ref}
      role="menu"
      data-testid="context-menu"
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[60] min-w-[196px] rounded-[9px] border border-[var(--border)] bg-[var(--bg)] p-1 shadow-xl select-none"
      style={{ left: pos.left, top: pos.top }}
    >
      {menu.header && (
        <div className="truncate border-b border-[var(--border)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--muted)]">
          {menu.header}
        </div>
      )}
      {menu.items.map((item, idx) => (
        <div key={item.id}>
          {item.dividerBefore && <div className="my-1 border-t border-[var(--border)]" />}
          <button
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onMouseEnter={() => setFocusIdx(idx)}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
            className={`flex w-full items-center justify-between gap-4 rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors cursor-pointer disabled:text-[var(--muted)] disabled:cursor-default ${
              focusIdx === idx
                ? item.danger
                  ? 'bg-[var(--danger)]/10 text-[var(--danger)]'
                  : 'bg-[var(--bg-hover)] text-[var(--ink)]'
                : item.danger
                  ? 'text-[var(--danger)]'
                  : 'text-[var(--ink-secondary)]'
            }`}
          >
            <span className="truncate">{item.label}</span>
            {item.shortcut && (
              <span className="shrink-0 font-mono text-[11px] text-[var(--muted)]">
                {item.shortcut}
              </span>
            )}
          </button>
        </div>
      ))}
    </div>
  );
});
