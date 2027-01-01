import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { apiFetch } from '../engine/apiToken';
import {
  AGENT_LABEL,
  AGENT_SHORT_LABEL,
  currentPick,
  effortsForAgent,
  filterPicks,
  modelPicks,
  modelStem,
  pickerAgents,
  picksForAgent,
  resolvePick,
  switchAgentSetup,
  type AgentModels,
  type ModelPick,
} from '../engine/modelPicks';
import type { CliEffort, CliLane } from '../engine/workGraphCli';

export interface PickedSetup {
  agent: CliLane;
  model: string;
  effort: CliEffort;
}

interface ModelPickerProps extends PickedSetup {
  /** `done` is false while the popover stays open (switching agent or effort). */
  onPick: (setup: PickedSetup, done: boolean) => void;
  onClose: () => void;
  /** Optional shortcut to the full Routing & Diagnostics drawer. */
  onOpenDrawer?: () => void;
}

let known: AgentModels[] | null = null; // shown at once the next time, then refreshed

/** Unified Agent + Model + Effort popover right above the dock. */
export const ModelPicker = memo(function ModelPicker({
  agent,
  model,
  effort,
  onPick,
  onClose,
  onOpenDrawer,
}: ModelPickerProps) {
  const [groups, setGroups] = useState<AgentModels[] | null>(known);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(-1);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        const res = await apiFetch('/api/rat-core/models?agent=all');
        const data = (await res.json()) as { groups?: AgentModels[]; reason?: string; error?: string };
        if (gone) return;
        if (res.ok && data.groups?.length) { setGroups((known = data.groups)); setError(''); }
        else setError(res.status === 401 ? 'Connect to RAT to load installed models. You can still choose an agent or type a model name.' : data.reason || data.error || 'RAT sent no models.');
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
      if (
        !box.current?.contains(target) &&
        !target.closest?.('[data-testid="setup-model"]') &&
        !target.closest?.('[data-testid="setup-agent"]')
      ) {
        onClose();
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);

  const agents = useMemo(() => pickerAgents(groups, agent), [groups, agent]);
  const picks = useMemo(() => modelPicks(agents.filter((a) => a !== 'auto').map((a) => groups?.find((g) => g.agent === a) ?? { agent: a, models: [] })), [groups, agents]);
  const custom = query.trim();
  const searching = custom.length > 0;

  const autoMatchesQuery = useMemo(() => {
    if (!searching) return false;
    const words = custom.toLowerCase().split(/\s+/).filter(Boolean);
    const hay = 'auto rat smart triage default';
    return words.every((w) => hay.includes(w));
  }, [custom, searching]);

  const shown = useMemo(
    () => (searching ? filterPicks(picks, query) : picksForAgent(picks, agent)),
    [searching, picks, query, agent],
  );

  const now = currentPick(picks, agent, model);
  const hasCustomPinned = Boolean(
    !searching && agent !== 'auto' && model && model !== 'default' && !now,
  );
  const hasExactMatch = Boolean(
    searching &&
      shown.some(
        (p) =>
          p.agent === agent &&
          (p.stem.toLowerCase() === custom.toLowerCase() ||
            Object.values(p.tiers).some((slug) => slug?.toLowerCase() === custom.toLowerCase())),
      ),
  );

  const cursor =
    at >= 0
      ? Math.min(at, Math.max(0, shown.length - 1))
      : searching
        ? 0
        : Math.max(0, now ? shown.indexOf(now) : 0);
  const efforts = effortsForAgent(agent, now);

  useEffect(() => {
    list.current?.querySelector('[data-cursor="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cursor, groups, agent, query]);

  const choose = (pick: ModelPick) => onPick({ agent: pick.agent, ...resolvePick(pick, effort) }, true);

  const selectAgent = (nextAgent: CliLane) => {
    onPick(switchAgentSetup(nextAgent, agent, model, effort), false);
    setAt(-1);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation(); // Esc closes this popover, not the chat behind it
    if (e.key === 'Escape') {
      onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length) {
        setAt((cursor + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
      }
    } else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      if (shown[cursor]) choose(shown[cursor]);
      else if (autoMatchesQuery) onPick(switchAgentSetup('auto', agent, model, effort), true);
      else if (custom && agent !== 'auto') onPick({ agent, model: custom, effort }, true);
      else onClose();
    }
  };

  return (
    <div
      ref={box}
      role="dialog"
      aria-label="Choose agent, model and effort"
      data-testid="model-picker"
      onKeyDown={onKeyDown}
      className="absolute bottom-full left-0 z-50 mb-2 flex max-h-[min(460px,68vh)] w-[min(370px,calc(100vw-32px))] flex-col overflow-hidden rounded-[10px] border border-[var(--border)] bg-[var(--bg)] shadow-xl"
    >
      {/* Search bar */}
      <div className="flex shrink-0 items-center border-b border-[var(--border)] px-3">
        <input
          ref={inputRef}
          autoFocus
          aria-label="Search agent or model"
          placeholder="Search agent or model, or type custom…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setAt(-1);
          }}
          className="w-full bg-transparent py-2 text-[12.5px] text-[var(--ink)] outline-none placeholder:text-[var(--muted)]"
        />
        {searching && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => {
              setQuery('');
              setAt(-1);
              inputRef.current?.focus();
            }}
            className="ml-1 shrink-0 rounded px-1 text-[12px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
          >
            ×
          </button>
        )}
      </div>

      {/* Agent selector chips (shown when browsing, hidden during global search) */}
      {!searching && (
        <div className="shrink-0 border-b border-[var(--border)] px-2.5 py-2">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--muted)]">
            <span>Agent</span>
            <span>{agent === 'auto' ? 'RAT routes per task' : AGENT_LABEL[agent] ?? agent}</span>
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Agent lanes">
            {agents.map((a) => {
              const active = a === agent;
              return (
                <button
                  key={a}
                  type="button"
                  data-testid={`agent-chip-${a}`}
                  aria-pressed={active}
                  title={AGENT_LABEL[a] ?? a}
                  onClick={() => selectAgent(a)}
                  className={`rounded-[6px] border px-2 py-1 text-[12px] transition-colors cursor-pointer ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                      : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)]'
                  }`}
                >
                  {AGENT_SHORT_LABEL[a] ?? a}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Models list */}
      <div
        ref={list}
        role="listbox"
        aria-label="Models"
        className="min-h-0 flex-1 overflow-y-auto p-1 [scrollbar-width:thin]"
      >
        {!searching && agent === 'auto' && (
          <p className="px-2.5 py-2.5 text-[12px] leading-relaxed text-[var(--muted)]">
            RAT picks the best agent and model for each message. Choose an agent above to pin one.
          </p>
        )}

        {!searching && agent !== 'auto' && (
          <>
            <div className="px-2.5 pb-1 pt-1.5 text-[11px] text-[var(--muted)]">
              Model · {AGENT_LABEL[agent] ?? agent}
            </div>
            {agent === 'codex' && groups && (groups.find((g) => g.agent === agent)?.models.filter((m) => m.slug !== 'default').length ?? 0) === 0 && <p className="px-2.5 py-2 text-[12px] text-[var(--muted)]">No named Codex models were returned. Type a model name above, or restart an older RAT server to load the CLI catalog.</p>}
            {hasCustomPinned && (
              <button
                type="button"
                role="option"
                aria-selected="true"
                onClick={() => onClose()}
                className="flex w-full items-center gap-2 rounded-[6px] bg-[var(--bg-hover)] px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink)] cursor-pointer"
              >
                <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{model}</span>
                <span className="shrink-0 text-[11px] text-[var(--muted)]">pinned</span>
                <span className="shrink-0 text-[var(--accent)]" aria-hidden="true">✓</span>
              </button>
            )}
            {!groups && (
              <p className="px-2.5 py-2 text-[12.5px] text-[var(--muted)]">
                {error || 'Loading models…'}
              </p>
            )}
          </>
        )}

        {searching && autoMatchesQuery && (
          <button
            type="button"
            role="option"
            aria-selected={agent === 'auto'}
            data-testid="model-auto"
            onClick={() => onPick(switchAgentSetup('auto', agent, model, effort), true)}
            className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
          >
            <span className="min-w-0 flex-1 truncate">Auto</span>
            <span className="shrink-0 text-[11px] text-[var(--muted)]">RAT picks</span>
            {agent === 'auto' && <span className="shrink-0 text-[var(--accent)]" aria-hidden="true">✓</span>}
          </button>
        )}

        {shown.map((p, i) => {
          const on = p === now;
          return (
            <div key={`${p.agent}/${p.stem}`}>
              {searching && p.agent !== shown[i - 1]?.agent && (
                <div className="px-2.5 pb-0.5 pt-2 text-[11px] text-[var(--muted)]">
                  {AGENT_LABEL[p.agent] ?? p.agent}
                </div>
              )}
              <button
                type="button"
                role="option"
                aria-selected={on}
                tabIndex={-1}
                data-cursor={i === cursor}
                data-testid={`model-${p.agent}-${p.stem || 'default'}`}
                title={p.stem || 'Use this agent’s default model'}
                onMouseMove={() => setAt(i)}
                onClick={() => choose(p)}
                className={`flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12.5px] cursor-pointer ${
                  i === cursor ? 'bg-[var(--bg-hover)] text-[var(--ink)]' : 'text-[var(--ink-secondary)]'
                }`}
              >
                <span className="min-w-0 flex-1 truncate">{p.label}</span>
                {!p.stem && <span className="shrink-0 text-[11px] text-[var(--muted)]">lane default</span>}
                {on && <span className="shrink-0 text-[var(--accent)]" aria-hidden="true">✓</span>}
              </button>
            </div>
          );
        })}

        {searching && agent !== 'auto' && !hasExactMatch && (
          <button
            type="button"
            data-testid="model-custom"
            onClick={() => onPick({ agent, model: custom, effort }, true)}
            className="mt-1 w-full rounded-[6px] border border-dashed border-[var(--border)] px-2.5 py-1.5 text-left text-[12px] text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            Use “{custom}” with {AGENT_LABEL[agent] ?? agent}
          </button>
        )}

        {searching && !autoMatchesQuery && shown.length === 0 && agent === 'auto' && (
          <p className="px-2.5 py-2 text-[12px] text-[var(--muted)]">
            No matching models. Clear search to pick an agent first.
          </p>
        )}
      </div>

      {/* Bottom bar: Effort + optional Routing drawer link */}
      {(efforts.length > 0 || onOpenDrawer) && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border)] px-2.5 py-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-1">
            {efforts.length > 0 && (
              <>
                <span className="mr-1 text-[11px] text-[var(--muted)]">Effort</span>
                {efforts.map((e) => (
                  <button
                    key={e}
                    type="button"
                    aria-pressed={e === effort}
                    data-testid={`model-effort-${e}`}
                    onClick={() =>
                      onPick(
                        {
                          agent,
                          model: now ? resolvePick(now, e).model : agent.startsWith('agy-') ? modelStem(model || '') : model || '',
                          effort: e,
                        },
                        false,
                      )
                    }
                    className={`rounded-[6px] px-2 py-0.5 cursor-pointer transition-colors ${
                      e === effort
                        ? 'bg-[var(--bg-hover)] font-medium text-[var(--ink)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {e}
                  </button>
                ))}
              </>
            )}
          </div>
          <button type="button" onClick={onClose} className="shrink-0 rounded bg-[var(--btn-primary)] px-2.5 py-1 text-[12px] font-medium text-[var(--btn-primary-ink)]">Done</button>
          {onOpenDrawer && (
            <button
              type="button"
              data-testid="model-picker-open-drawer"
              onClick={() => {
                onClose();
                onOpenDrawer();
              }}
              className="shrink-0 text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              Routing…
            </button>
          )}
        </div>
      )}
    </div>
  );
});
