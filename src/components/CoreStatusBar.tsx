import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Loader2,
  RefreshCw,
  Scissors,
  XCircle,
} from 'lucide-react';
import {
  AGENT_P_CORE_LANES,
  formatQuotaCompact,
  formatVitalsCompact,
  resolveActiveRuntime,
  type AgentPCoreLaneSelection,
  type AgentPCoreStatus,
  type AgentPCoreVitals,
} from '../engine/agentPCoreBridge';

interface CoreStatusBarProps {
  status: AgentPCoreStatus | null;
  vitals: AgentPCoreVitals | null;
  pinnedLane: AgentPCoreLaneSelection;
  onChangeLane: (lane: AgentPCoreLaneSelection) => void;
  loading: boolean;
  runningHandoff: boolean;
  onRefresh: () => void;
  onOpenVitals: () => void;
  onTriggerHandoff: () => void;
}

export function CoreStatusBar({
  status,
  vitals,
  pinnedLane,
  onChangeLane,
  loading,
  runningHandoff,
  onRefresh,
  onOpenVitals,
  onTriggerHandoff,
}: CoreStatusBarProps) {
  const activeRuntime = resolveActiveRuntime(status, pinnedLane);
  const quotaText = formatQuotaCompact(activeRuntime);
  const vitalsText = formatVitalsCompact(vitals);
  const health = vitals?.overall ?? 'ok';
  const hasVitals = Boolean(vitals?.available && vitals.sessions.length > 0);
  const laneDisplay =
    pinnedLane === 'auto'
      ? status?.route?.agent
        ? `auto (${status.route.agent})`
        : 'auto'
      : pinnedLane;

  const healthColor =
    health === 'rot'
      ? 'text-[var(--danger)]'
      : health === 'drifting'
        ? 'text-[var(--warn)]'
        : 'text-[var(--ok)]';

  return (
    <div
      aria-label="Trạng thái nhanh agent_p_core"
      data-testid="core-status-bar"
      className="relative z-10 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-[var(--hairline)] py-1.5 font-mono-tabular text-[11px] text-[var(--muted)]"
    >
      {/* Left: Lane switcher · Quota · Session vitals */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <label className="relative inline-flex cursor-pointer items-center gap-1 rounded-md border border-transparent px-1 py-0.5 font-mono-tabular text-[11px] font-medium text-[var(--ink)] transition-colors hover:border-[var(--hairline)] focus-within:border-[var(--accent)]">
          <span className="sr-only">Chọn agent lane</span>
          <span>{laneDisplay}</span>
          <ChevronDown className="h-3 w-3 opacity-60" aria-hidden="true" />
          <select
            aria-label="Chọn agent lane"
            data-testid="core-lane-select"
            value={pinnedLane}
            onChange={(e) => onChangeLane(e.target.value as AgentPCoreLaneSelection)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          >
            <option value="auto">
              auto{status?.route?.agent ? ` (${status.route.agent})` : ''}
            </option>
            {AGENT_P_CORE_LANES.map((lane) => {
              const rt = status?.runtimes.find(
                (r) => r.name === (lane === 'agy-cheap' ? 'agy-gemini' : lane)
              );
              const suffix = rt ? (rt.available ? '' : ' · off') : '';
              return (
                <option key={lane} value={lane}>
                  {lane}
                  {suffix}
                </option>
              );
            })}
          </select>
        </label>

        <span aria-hidden="true" className="opacity-45">
          ·
        </span>

        <span
          data-testid="core-quota-summary"
          className={
            activeRuntime && !activeRuntime.healthy && activeRuntime.available
              ? 'text-[var(--warn)]'
              : 'text-[var(--muted)]'
          }
          title={activeRuntime?.note || 'Hạn mức agent đang chọn'}
        >
          {status?.available ? quotaText : 'core offline'}
        </span>

        <span aria-hidden="true" className="opacity-45">
          ·
        </span>

        <button
          type="button"
          data-testid="core-vitals-trigger"
          onClick={onOpenVitals}
          className="inline-flex cursor-pointer items-center gap-1 text-[11px] transition-colors hover:text-[var(--ink)]"
          title="Xem chi tiết runtimes & sức khỏe phiên"
        >
          {hasVitals ? (
            <>
              {health === 'rot' ? (
                <XCircle className={`h-3 w-3 ${healthColor}`} />
              ) : health === 'drifting' ? (
                <AlertTriangle className={`h-3 w-3 ${healthColor}`} />
              ) : (
                <CheckCircle2 className={`h-3 w-3 ${healthColor}`} />
              )}
              <span className="text-[var(--ink)]">{vitalsText}</span>
              <span className={`font-medium ${healthColor}`}>{health}</span>
            </>
          ) : (
            <>
              <Activity className="h-3 w-3 opacity-70" />
              <span>{vitalsText}</span>
            </>
          )}
        </button>
      </div>

      {/* Right: Quick /handoff action + silent refresh */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="core-handoff-btn"
          disabled={runningHandoff}
          onClick={onTriggerHandoff}
          title="Nén trạng thái phiên hiện tại thành bản bàn giao gọn (/handoff)"
          className={`inline-flex cursor-pointer items-center gap-1 transition-colors disabled:opacity-50 ${
            health === 'rot' || health === 'drifting'
              ? 'font-medium text-[var(--warn)] hover:text-[var(--ink)]'
              : 'text-[var(--muted)] hover:text-[var(--accent)]'
          }`}
        >
          {runningHandoff ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Scissors className="h-3 w-3" />
          )}
          <span>/handoff</span>
        </button>

        <button
          type="button"
          data-testid="core-refresh-btn"
          onClick={onRefresh}
          disabled={loading}
          aria-label="Làm mới trạng thái agent_p_core"
          title="Làm mới trạng thái runtimes & vitals"
          className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--muted)] transition-colors hover:text-[var(--ink)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>
    </div>
  );
}
