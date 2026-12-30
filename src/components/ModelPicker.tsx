import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { apiFetch } from '../engine/apiToken';
import {
  AGENT_LABEL, currentPick, effortsOf, filterPicks, modelPicks, modelStem, resolvePick, type AgentModels, type ModelPick,
} from '../engine/modelPicks';
import type { CliEffort, CliLane } from '../engine/workGraphCli';

export interface PickedSetup {
  agent: CliLane;
  model: string;
  effort: CliEffort;
}

interface ModelPickerProps extends PickedSetup {
  /** `done` is false while the list stays open (an effort was changed). */
  onPick: (setup: PickedSetup, done: boolean) => void;
  onClose: () => void;
}

let known: AgentModels[] | null = null; // shown at once the next time, then refreshed

/** Every model of every agent, like `/model` in the terminal. Opens above the line it belongs to. */
export const ModelPicker = memo(function ModelPicker({ agent, model, effort, onPick, onClose }: ModelPickerProps) {
  const [groups, setGroups] = useState<AgentModels[] | null>(known);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(-1);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        const res = await apiFetch('/api/rat-core/models?agent=all');
        const data = (await res.json()) as { groups?: AgentModels[]; reason?: string; error?: string };
        if (gone) return;
        if (data.groups?.length) setGroups((known = data.groups));
        else setError(data.reason || data.error || 'RAT sent no models.');
      } catch {
        if (!gone) setError('Could not reach RAT.');
      }
    })();
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element;
      if (!box.current?.contains(target) && !target.closest?.('[data-testid="setup-model"]')) onClose();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);

  const picks = useMemo(() => modelPicks(groups ?? []), [groups]);
  const shown = useMemo(() => filterPicks(picks, query), [picks, query]);
  const now = currentPick(picks, agent, model);
  const cursor = at >= 0 ? Math.min(at, shown.length - 1) : query.trim() ? 0 : Math.max(0, now ? shown.indexOf(now) : 0);
  const efforts = effortsOf(now);

  useEffect(() => {
    list.current?.querySelector('[data-cursor="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cursor, groups]);

  const choose = (pick: ModelPick) => onPick({ agent: pick.agent, ...resolvePick(pick, effort) }, true);
  const custom = query.trim();

  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation(); // Esc closes this list, not the chat behind it
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length) setAt((cursor + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
    } else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      if (shown[cursor]) choose(shown[cursor]);
      else if (custom && groups) onPick({ agent, model: custom, effort }, true);
    }
  };

  return (
    <div
      ref={box}
      role="dialog"
      aria-label="Choose a model"
      data-testid="model-picker"
      onKeyDown={onKeyDown}
      className="absolute bottom-full left-0 z-50 mb-2 flex max-h-[min(420px,60vh)] w-[min(320px,calc(100vw-48px))] flex-col overflow-hidden rounded-[10px] border border-[var(--border)] bg-[var(--bg)] shadow-xl"
    >
      <input
        autoFocus
        aria-label="Find a model"
        placeholder="Find or type a model…"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setAt(-1);
        }}
        className="w-full shrink-0 border-b border-[var(--border)] bg-transparent px-3 py-2 text-[12.5px] text-[var(--ink)] outline-none placeholder:text-[var(--muted)]"
      />
      <div ref={list} role="listbox" aria-label="Models" className="min-h-0 flex-1 overflow-y-auto p-1 [scrollbar-width:thin]">
        {!groups && <p className="px-2.5 py-2 text-[12.5px] text-[var(--muted)]">{error || 'Loading models…'}</p>}
        {shown.map((p, i) => {
          const on = p === now;
          return (
            <div key={`${p.agent}/${p.stem}`}>
              {p.agent !== shown[i - 1]?.agent && (
                <div className="px-2.5 pb-0.5 pt-2 text-[11px] text-[var(--muted)]">{AGENT_LABEL[p.agent] ?? p.agent}</div>
              )}
              <button
                type="button"
                role="option"
                aria-selected={on}
                tabIndex={-1}
                data-cursor={i === cursor}
                data-testid={`model-${p.agent}-${p.stem || 'default'}`}
                title={p.stem || 'RAT picks the model for each task'}
                onMouseMove={() => setAt(i)}
                onClick={() => choose(p)}
                className={`flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] cursor-pointer ${
                  i === cursor ? 'bg-[var(--bg-hover)] text-[var(--ink)]' : 'text-[var(--ink-secondary)]'
                }`}
              >
                <span className="min-w-0 flex-1 truncate">{p.label}</span>
                {!p.stem && <span className="shrink-0 text-[11px] text-[var(--muted)]">RAT picks</span>}
                {on && <span className="shrink-0 text-[var(--accent)]" aria-hidden="true">✓</span>}
              </button>
            </div>
          );
        })}
        {groups && shown.length === 0 && (
          <button
            type="button"
            data-testid="model-custom"
            onClick={() => onPick({ agent, model: custom, effort }, true)}
            className="w-full rounded-[6px] bg-[var(--bg-hover)] px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink)] cursor-pointer"
          >
            Use “{custom}” with {AGENT_LABEL[agent] ?? agent}
          </button>
        )}
      </div>
      {efforts.length > 0 && (
        <div className="flex shrink-0 items-center gap-1 border-t border-[var(--border)] px-2.5 py-2 text-[12.5px]">
          <span className="mr-1 text-[var(--muted)]">Effort</span>
          {efforts.map((e) => (
            <button
              key={e}
              type="button"
              aria-pressed={e === effort}
              data-testid={`model-effort-${e}`}
              onClick={() => onPick({ agent, model: now ? resolvePick(now, e).model : modelStem(model), effort: e }, false)}
              className={`rounded-[6px] px-2 py-0.5 cursor-pointer ${
                e === effort ? 'bg-[var(--bg-hover)] text-[var(--ink)]' : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              {e}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});
