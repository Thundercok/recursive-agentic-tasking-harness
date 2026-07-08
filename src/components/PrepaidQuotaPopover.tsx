import { useEffect, useRef, useState } from 'react';
import { Plus, RotateCcw } from 'lucide-react';
import type { ContextHealthSnapshot } from '../engine/contextHealth';
import type {
  PrepaidQuotaSnapshot,
  AgentPCoreChatHealth,
  AgentPCoreDietSavings,
} from '../engine/agentPCoreBridge';
import { HardwareLed } from './HardwareOrnaments';

interface PrepaidQuotaPopoverProps {
  prepaidQuota: PrepaidQuotaSnapshot | null;
  loadingQuota: boolean;
  quotaError: string | null;
  onMutatePrepaidQuota: (payload: {
    balanceTokens?: number;
    topUpTokens?: number;
    resetUsage?: boolean;
  }) => Promise<void>;
  coreHealth: AgentPCoreChatHealth | null;
  dietSavings: AgentPCoreDietSavings | null;
  contextHealth: ContextHealthSnapshot;
  runningHandoff: boolean;
  runningTrim: boolean;
  onRunHandoff: () => void;
  onRunTrim?: () => void;
  onNewConversation: () => void;
}

const PRESET_BALANCES = [
  { label: '100k', value: 100_000 },
  { label: '250k', value: 250_000 },
  { label: '1M', value: 1_000_000 },
];

function formatTokenShort(tokens: number): string {
  const n = Math.max(0, Math.round(tokens));
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

export function PrepaidQuotaPopover({
  prepaidQuota,
  loadingQuota,
  quotaError,
  onMutatePrepaidQuota,
  coreHealth,
  dietSavings,
  contextHealth,
  runningHandoff,
  runningTrim,
  onRunHandoff,
  onRunTrim,
  onNewConversation,
}: PrepaidQuotaPopoverProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!popoverOpen) return;
    function onDocClick(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setPopoverOpen(false);
    }
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [popoverOpen]);

  const usagePct = prepaidQuota?.usagePct ?? 0;
  const quotaRatio = Math.max(0, Math.min(1, usagePct / 100));
  const quotaLevel: 'healthy' | 'warning' | 'critical' =
    usagePct >= 90 ? 'critical' : usagePct >= 70 ? 'warning' : 'healthy';

  const quotaToneClass =
    quotaLevel === 'critical'
      ? 'text-[var(--danger)]'
      : quotaLevel === 'warning'
        ? 'text-[var(--warn)]'
        : 'text-[var(--ok)]';

  const ledFillClass =
    quotaLevel === 'critical'
      ? 'owca-led-fill owca-led-fill--danger'
      : quotaLevel === 'warning'
        ? 'owca-led-fill owca-led-fill--amber'
        : 'owca-led-fill';

  const ledTone =
    quotaLevel === 'critical' ? 'red' : quotaLevel === 'warning' ? 'amber' : 'green';

  const quotaStatusWord =
    quotaLevel === 'critical' ? 'low' : quotaLevel === 'warning' ? 'watching' : 'prepaid';

  return (
    <div ref={popoverRef} className="relative">
      <button
        type="button"
        data-testid="prepaid-quota-indicator"
        data-quota-level={quotaLevel}
        aria-expanded={popoverOpen}
        aria-label={
          prepaidQuota
            ? `Prepaid quota: ${formatTokenShort(prepaidQuota.usedTokens)} of ${formatTokenShort(prepaidQuota.balanceTokens)} tokens used (${prepaidQuota.usagePct}%)`
            : 'Prepaid quota status'
        }
        onClick={() => setPopoverOpen((v) => !v)}
        className="owca-recessed-slot inline-flex items-center gap-2 px-2.5 py-1 transition-all hover:border-[var(--accent)]/60 cursor-pointer whitespace-nowrap"
      >
        {loadingQuota && !prepaidQuota ? (
          <span className="text-[11.5px] font-medium leading-none text-[#9de5df]">syncing…</span>
        ) : !prepaidQuota && quotaError ? (
          <span className="text-[11.5px] font-medium leading-none text-[#ffb156]">
            {quotaError}
          </span>
        ) : (
          <>
            <span
              data-testid="prepaid-quota-bar"
              aria-hidden="true"
              className="owca-led-track relative h-[7px] w-14"
            >
              <span
                data-testid="prepaid-quota-fill"
                className={`${ledFillClass} block h-full w-full origin-left transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]`}
                style={{
                  transform: `scaleX(${quotaRatio})`,
                }}
              />
            </span>

            <span className="inline-flex items-baseline gap-1.5">
              <span
                className={`text-[11.5px] font-semibold leading-normal ${
                  quotaLevel === 'critical'
                    ? 'text-[#ff8585]'
                    : quotaLevel === 'warning'
                      ? 'text-[#ffb454]'
                      : 'text-[#6ee7b7]'
                }`}
              >
                {quotaStatusWord}
              </span>

              <span
                data-testid="prepaid-quota-readout"
                className="hidden font-mono-tabular text-[11px] leading-normal text-[#c5f3ef] sm:inline"
              >
                {formatTokenShort(prepaidQuota?.usedTokens ?? 0)}/
                {formatTokenShort(prepaidQuota?.balanceTokens ?? 250_000)}
              </span>
            </span>
          </>
        )}
      </button>

      {popoverOpen && (
        <div
          role="dialog"
          aria-label="Prepaid quota and health details"
          data-testid="prepaid-quota-popover"
          className="agent-p-paper-sheet agent-p-popover-in absolute left-1/2 top-full z-40 mt-2 w-[min(320px,calc(100vw-2rem))] -translate-x-1/2 space-y-2.5 rounded-xl p-4 font-sans text-[12px] text-[var(--ink)]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-display text-[13.5px] font-bold leading-none text-[var(--ink)]">
              <HardwareLed tone={prepaidQuota ? ledTone : 'off'} size="xs" />
              <span>Prepaid Quota</span>
            </span>
            <span className={`font-mono-tabular text-[11.5px] font-semibold ${quotaToneClass}`}>
              {prepaidQuota ? `${formatTokenShort(prepaidQuota.remainingTokens)} left` : 'offline'}
            </span>
          </div>

          <div className="space-y-1.5">
            <div className="owca-led-track h-2.5 w-full">
              <div
                className={`${ledFillClass} h-full w-full origin-left transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]`}
                style={{
                  transform: `scaleX(${quotaRatio})`,
                }}
              />
            </div>
            <div className="flex items-center justify-between font-mono-tabular text-[11px] text-[var(--muted)]">
              <span>{formatTokenShort(prepaidQuota?.usedTokens ?? 0)} used</span>
              <span>
                {usagePct}% of {(prepaidQuota?.balanceTokens ?? 250_000).toLocaleString()}
              </span>
            </div>
          </div>

          {prepaidQuota && (
            <div className="owca-seam-t space-y-1.5 pt-2.5 text-[11.5px]">
              <div className="flex items-center justify-between text-[var(--ink-secondary)]">
                <span className="font-medium leading-none">Chat stream</span>
                <span className="font-mono-tabular">
                  {formatTokenShort(prepaidQuota.breakdown.chat)}
                </span>
              </div>
              <div className="flex items-center justify-between text-[var(--ink-secondary)]">
                <span className="font-medium leading-none">Agent runs</span>
                <span className="font-mono-tabular">
                  {formatTokenShort(prepaidQuota.breakdown.agent)}
                </span>
              </div>
              <div className="flex items-center justify-between text-[var(--ink-secondary)]">
                <span className="font-medium leading-none">External tools</span>
                <span className="font-mono-tabular">
                  {formatTokenShort(prepaidQuota.breakdown.qa + prepaidQuota.breakdown.translate)}
                </span>
              </div>
            </div>
          )}

          {coreHealth && (
            <div className="owca-seam-t space-y-1.5 pt-2.5 text-[11.5px]">
              <div className="flex items-center justify-between text-[var(--ink-secondary)]">
                <span className="font-medium leading-none">Chat health</span>
                <span
                  className={`font-mono-tabular font-semibold ${
                    coreHealth.level === 'rot'
                      ? 'text-[var(--danger)]'
                      : coreHealth.level === 'drifting'
                        ? 'text-[var(--warn)]'
                        : 'text-[var(--ok)]'
                  }`}
                >
                  {coreHealth.score}% · {coreHealth.syndrome}
                </span>
              </div>
              {coreHealth.burn_per_turn > 0 && (
                <div className="flex items-center justify-between text-[var(--muted)]">
                  <span className="font-medium leading-none">Burn / turn</span>
                  <span className="font-mono-tabular">
                    ~{formatTokenShort(coreHealth.burn_per_turn)}
                    {coreHealth.est_turns_left != null ? ` · ~${coreHealth.est_turns_left}t left` : ''}
                  </span>
                </div>
              )}
              {dietSavings && dietSavings.total_saved_tokens > 0 && (
                <div className="flex items-center justify-between text-[var(--ok)]">
                  <span className="font-medium leading-none">Token diet saved</span>
                  <span className="font-mono-tabular font-semibold">
                    +{formatTokenShort(dietSavings.total_saved_tokens)}
                  </span>
                </div>
              )}
            </div>
          )}

          <div className="owca-seam-t space-y-2 pt-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium leading-none text-[var(--muted)]">
                Balance cap
              </span>
              <div className="flex items-center gap-1">
                {PRESET_BALANCES.map((preset) => {
                  const active = prepaidQuota?.balanceTokens === preset.value;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      disabled={loadingQuota}
                      onClick={() => void onMutatePrepaidQuota({ balanceTokens: preset.value })}
                      className={`h-6 px-2 font-mono-tabular text-[10.5px] ${
                        active
                          ? 'agent-p-hand-btn agent-p-hand-btn-primary'
                          : 'agent-p-sticker-btn text-[var(--ink-secondary)]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="prepaid-topup-btn"
                disabled={loadingQuota}
                onClick={() => void onMutatePrepaidQuota({ topUpTokens: 100_000 })}
                className="agent-p-sticker-btn h-7 gap-1 px-2.5 font-mono-tabular text-[11px] disabled:opacity-45"
              >
                <Plus className="h-3 w-3 text-[var(--accent)]" />
                <span>100k</span>
              </button>

              <button
                type="button"
                data-testid="prepaid-reset-btn"
                disabled={loadingQuota || (prepaidQuota?.usedTokens ?? 0) === 0}
                onClick={() => void onMutatePrepaidQuota({ resetUsage: true })}
                className="agent-p-sticker-btn h-7 gap-1 px-2.5 text-[11px] disabled:opacity-40"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset cycle</span>
              </button>
            </div>
          </div>

          <div className="owca-seam-t flex items-center justify-between gap-2 pt-2.5 text-[11px] text-[var(--muted)]">
            <span
              title={prepaidQuota?.model ?? 'gemini-4-hydrogen'}
              className="font-mono-tabular whitespace-nowrap"
            >
              {contextHealth.turnCount} {contextHealth.turnCount === 1 ? 'turn' : 'turns'}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setPopoverOpen(false);
                  onNewConversation();
                }}
                className="agent-p-sticker-btn h-6 px-2 text-[11px]"
              >
                new
              </button>
              {onRunTrim && (
                <button
                  type="button"
                  disabled={runningTrim}
                  onClick={() => {
                    setPopoverOpen(false);
                    onRunTrim();
                  }}
                  title="Drop hidden tool sludge in-place (0 quota)"
                  className="agent-p-sticker-btn h-6 px-2 font-mono-tabular text-[11px] disabled:opacity-45"
                >
                  /trim
                </button>
              )}
              <button
                type="button"
                disabled={runningHandoff}
                onClick={() => {
                  setPopoverOpen(false);
                  onRunHandoff();
                }}
                title="Compress active session context (0 cloud quota)"
                className="agent-p-hand-btn agent-p-hand-btn-primary h-6 px-2 font-mono-tabular text-[11px]"
              >
                /handoff
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
