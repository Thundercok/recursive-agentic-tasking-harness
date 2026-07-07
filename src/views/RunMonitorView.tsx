import { AlertTriangle, Pause, Play, RefreshCw, ShieldAlert } from 'lucide-react';
import type { ModuleRenderProps } from '../types/moduleContract';
import type { RunMonitorData } from '../types/viewSpec';

function formatDuration(seconds: number | null): string {
  if (seconds === null || Number.isNaN(seconds)) return '—';
  const totalMin = Math.floor(seconds / 60);
  const remSec = Math.floor(seconds % 60);
  if (totalMin >= 60) {
    return `${Math.floor(totalMin / 60)}h ${String(totalMin % 60).padStart(2, '0')}m`;
  }
  if (totalMin > 0) {
    return `${totalMin}m ${String(remSec).padStart(2, '0')}s`;
  }
  return `${remSec}s`;
}

export function RunMonitorView({ spec, emitAction }: ModuleRenderProps<RunMonitorData>) {
  const { active, runs, refusal, lastSignal } = spec.data;

  const progressPct =
    active?.progress && active.progress.total > 0
      ? Math.min(100, Math.round((active.progress.done / active.progress.total) * 100))
      : null;

  return (
    <div className="space-y-4">
      {refusal && (
        <div
          role="alert"
          className="p-3.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2 text-xs font-semibold">
            <span className="inline-flex items-center gap-1.5">
              <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              Refused on purpose · exit_code {refusal.exitCode}
            </span>
            <span className="font-mono text-amber-800 dark:text-amber-300">{refusal.command}</span>
          </div>
          <p className="text-xs leading-relaxed">{refusal.reason}</p>
        </div>
      )}

      {lastSignal && (
        <div className="p-3 rounded-md border border-slate-200 dark:border-[#2A3446] bg-slate-50 dark:bg-[#0D1118] text-xs space-y-1">
          <div className="font-mono text-slate-900 dark:text-[#E6EDF3]">
            {lastSignal.signal} dispatched · PID {lastSignal.pids.join(', ') || 'none'}
          </div>
          {lastSignal.note && (
            <div className="text-slate-600 dark:text-[#9BA7B8]">{lastSignal.note}</div>
          )}
        </div>
      )}

      {active ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#222A38]">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-sm font-semibold font-mono text-slate-900 dark:text-[#E6EDF3]">
                  {active.name}
                </h4>
                <span className="text-slate-400 dark:text-[#556275]" aria-hidden="true">·</span>
                <span
                  className={`text-xs font-mono font-medium ${
                    active.paused
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {active.paused ? 'PAUSED (SIGSTOP)' : 'RUNNING'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-[#8B98AB] font-mono tabular-nums">
                <span>step: {active.current}</span>
                <span aria-hidden="true">·</span>
                <span>elapsed: {formatDuration(active.elapsed_s)}</span>
                <span aria-hidden="true">·</span>
                <span>eta: {formatDuration(active.eta_s)}</span>
                <span aria-hidden="true">·</span>
                <span>{active.jobs.length} MLX proc(s)</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {active.paused ? (
                <button
                  type="button"
                  onClick={() =>
                    emitAction({
                      type: 'run_command',
                      label: `Resume ${active.name}`,
                      command: ['runs', 'resume', active.name],
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-emerald-600 text-white hover:bg-emerald-500 transition-colors whitespace-nowrap shrink-0"
                >
                  <Play className="h-3.5 w-3.5" />
                  Resume (SIGCONT)
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    emitAction({
                      type: 'run_command',
                      label: `Pause ${active.name}`,
                      command: ['runs', 'pause', active.name],
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-amber-500/40 text-amber-800 dark:text-amber-300 hover:bg-amber-500/10 transition-colors whitespace-nowrap shrink-0"
                >
                  <Pause className="h-3.5 w-3.5" />
                  Pause (SIGSTOP)
                </button>
              )}

              <button
                type="button"
                onClick={() =>
                  emitAction({
                    type: 'run_command',
                    label: 'Refresh run status',
                    command: ['runs', 'status'],
                  })
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-[#2A3446] text-slate-700 dark:text-[#C9D3DF] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </button>
            </div>
          </div>

          {active.progress && progressPct !== null && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-mono tabular-nums text-slate-600 dark:text-[#9BA7B8]">
                <span className="truncate">{active.progress.file}</span>
                <span>
                  {active.progress.done} / {active.progress.total} ({progressPct}%)
                </span>
              </div>
              <div className="h-1.5 w-full bg-slate-200 dark:bg-[#1D2433] rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    active.paused ? 'bg-amber-500' : 'bg-blue-500'
                  }`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          {active.lock_state?.labelDeskLocked && (
            <div className="flex flex-wrap items-center justify-between gap-2 py-2 px-3 rounded-md border border-slate-200 dark:border-[#222A38] bg-slate-50 dark:bg-[#0D1118] text-xs">
              <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-[#C9D3DF]">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                {active.lock_state.reason}
              </span>
              <button
                type="button"
                onClick={() =>
                  emitAction({
                    type: 'run_command',
                    label: `Test exit 3 lock on ${active.name}`,
                    command: ['label', active.name],
                  })
                }
                className="font-mono text-xs text-amber-700 dark:text-amber-400 hover:underline whitespace-nowrap shrink-0"
              >
                Verify exit 3 lock
              </button>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#222A38] text-slate-500 dark:text-[#7F8C9F]">
                  <th className="py-2 pr-3 font-medium">Step</th>
                  <th className="py-2 pr-3 font-medium">Started</th>
                  <th className="py-2 pr-3 font-medium">State</th>
                  <th className="py-2 text-right font-medium">Duration</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-[#1D2433] font-mono tabular-nums">
                {active.steps.map((step) => (
                  <tr key={step.name} className="hover:bg-slate-50 dark:hover:bg-[#161D29]">
                    <td className="py-2 pr-3 text-slate-900 dark:text-[#E6EDF3]">{step.name}</td>
                    <td className="py-2 pr-3 text-slate-600 dark:text-[#9BA7B8]">{step.started}</td>
                    <td className="py-2 pr-3">
                      <span
                        className={
                          step.status === 'active'
                            ? active.paused
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-blue-600 dark:text-blue-400'
                            : 'text-slate-500 dark:text-[#7F8C9F]'
                        }
                      >
                        {step.status === 'active' && active.paused ? 'paused' : step.status}
                      </span>
                    </td>
                    <td className="py-2 text-right text-slate-700 dark:text-[#C9D3DF]">
                      {formatDuration(step.duration_s)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
            <button
              type="button"
              onClick={() =>
                emitAction({
                  type: 'run_command',
                  label: 'Test run mismatch guard',
                  command: ['runs', 'pause', 'wrong-run-name'],
                })
              }
              className="px-2.5 py-1 rounded border border-slate-200 dark:border-[#2A3446] text-slate-600 dark:text-[#9BA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
            >
              Test mismatch guard (exit 3)
            </button>
            <button
              type="button"
              onClick={() =>
                emitAction({
                  type: 'run_command',
                  label: 'Check local tasks',
                  command: ['tasks'],
                })
              }
              className="px-2.5 py-1 rounded border border-slate-200 dark:border-[#2A3446] text-slate-600 dark:text-[#9BA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
            >
              Inspect CPU/RAM tasks
            </button>
          </div>
        </div>
      ) : (
        <div className="text-sm text-slate-600 dark:text-[#9BA7B8]">
          No active MLX run detected in <span className="font-mono">audit/</span>.
        </div>
      )}

      {runs.length > 0 && (
        <div className="pt-3 border-t border-slate-200 dark:border-[#222A38] space-y-2">
          <div className="text-xs font-medium text-slate-500 dark:text-[#7F8C9F]">
            Recent runs in audit/
          </div>
          <div className="divide-y divide-slate-200/70 dark:divide-[#1D2433] text-xs font-mono tabular-nums">
            {runs.map((r) => (
              <div key={r.name} className="py-1.5 flex items-center justify-between gap-2">
                <span className="text-slate-900 dark:text-[#E6EDF3] truncate">{r.name}</span>
                <span className="text-slate-500 dark:text-[#8B98AB] shrink-0">
                  {r.done ? 'done' : r.last_step ?? 'active'} · {r.steps} steps
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
