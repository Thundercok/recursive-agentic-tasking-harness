import { Check, ChevronDown, ChevronRight, Loader2, Play, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import type { ModuleRenderProps } from '../types/moduleContract';
import type { HarnessJobState, HarnessStage } from '../types/viewSpec';

const STAGE_ORDER: HarnessStage[] = ['queued', 'reasoning', 'proposing_actions', 'done'];

const STAGE_LABELS: Record<HarnessStage, string> = {
  queued: 'Queued',
  reasoning: 'Reasoning',
  proposing_actions: 'Proposing actions',
  done: 'Ready',
  error: 'Error',
  cancelled: 'Cancelled',
};

export function HarnessActionCard({ spec, emitAction }: ModuleRenderProps<HarnessJobState>) {
  const job = spec.data;
  const [traceOpen, setTraceOpen] = useState(false);

  const isRunning =
    job.stage === 'queued' || job.stage === 'reasoning' || job.stage === 'proposing_actions';
  const currentIdx = STAGE_ORDER.indexOf(job.stage);

  return (
    <div className="space-y-4">
      {/* Compact horizontal stage progress */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-[#222A38]">
        <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
          {STAGE_ORDER.map((stage, idx) => {
            const reached =
              job.stage === 'done' || (currentIdx >= 0 && idx <= currentIdx);
            const isCurrent = job.stage === stage && isRunning;
            return (
              <div key={stage} className="inline-flex items-center gap-2">
                {idx > 0 && (
                  <span className="text-slate-300 dark:text-[#334055]" aria-hidden="true">/</span>
                )}
                <span
                  className={
                    isCurrent
                      ? 'text-blue-600 dark:text-blue-400 font-semibold inline-flex items-center gap-1'
                      : reached
                        ? 'text-slate-900 dark:text-[#E6EDF3]'
                        : 'text-slate-400 dark:text-[#556275]'
                  }
                >
                  {isCurrent && <Loader2 className="h-3 w-3 animate-spin" />}
                  {STAGE_LABELS[stage]}
                </span>
              </div>
            );
          })}
          {(job.stage === 'error' || job.stage === 'cancelled') && (
            <>
              <span className="text-slate-300 dark:text-[#334055]" aria-hidden="true">/</span>
              <span className="text-red-600 dark:text-red-400 font-semibold">
                {STAGE_LABELS[job.stage]}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs font-mono tabular-nums text-slate-500 dark:text-[#7F8C9F]">
          <span>{job.mode === 'external-harness' ? 'external harness' : 'local adapter'}</span>
          <span aria-hidden="true">·</span>
          <span>{job.elapsedMs}ms</span>
        </div>
      </div>

      {/* Concise Outcome Summary */}
      {isRunning ? (
        <div className="space-y-2 py-1">
          <div className="text-sm text-slate-700 dark:text-[#C9D3DF]">
            {job.events[job.events.length - 1]?.label ?? 'Running heavy reasoning job...'}
          </div>
          <div className="text-xs font-mono text-slate-500 dark:text-[#7F8C9F]">
            {job.endpoint} · {job.events[job.events.length - 1]?.detail ?? 'streaming stage updates'}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm leading-relaxed text-slate-900 dark:text-[#E6EDF3] font-medium">
            {job.summary}
          </p>

          {job.rationale.length > 0 && (
            <ul className="space-y-1.5 text-xs leading-relaxed text-slate-600 dark:text-[#9BA7B8]">
              {job.rationale.map((line, idx) => (
                <li key={idx} className="flex items-baseline gap-2">
                  <span className="font-mono text-slate-400 dark:text-[#556275] shrink-0">
                    {String(idx + 1).padStart(2, '0')}.
                  </span>
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          )}

          {/* Concrete executable actions */}
          {job.actions.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-[#222A38]">
              <div className="text-xs font-medium text-slate-500 dark:text-[#7F8C9F]">
                Proposed actions
              </div>
              <div className="divide-y divide-slate-200/80 dark:divide-[#1D2433] border border-slate-200 dark:border-[#222A38] rounded-md overflow-hidden">
                {job.actions.map((action) => {
                  const executed = action.status === 'executed';
                  const dismissed = action.status === 'dismissed';
                  return (
                    <div
                      key={action.id}
                      className="p-3 bg-slate-50/70 dark:bg-[#0D1118] flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="font-medium text-slate-900 dark:text-[#E6EDF3]">
                            {action.label}
                          </span>
                          <span className="text-slate-400 dark:text-[#556275]" aria-hidden="true">·</span>
                          <span className="font-mono text-slate-500 dark:text-[#7F8C9F]">
                            {action.kind}
                          </span>
                        </div>
                        {action.description && (
                          <div className="text-xs text-slate-600 dark:text-[#8B98AB]">
                            {action.description}
                          </div>
                        )}
                        {action.resultNote && (
                          <div className="text-xs font-mono text-emerald-700 dark:text-emerald-400">
                            {action.resultNote}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {executed ? (
                          <span className="inline-flex items-center gap-1 text-xs font-mono text-emerald-700 dark:text-emerald-400 px-2 py-1">
                            <Check className="h-3.5 w-3.5" />
                            Done
                          </span>
                        ) : dismissed ? (
                          <span className="text-xs font-mono text-slate-500 px-2 py-1">Dismissed</span>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                emitAction({
                                  type: 'execute_proposed_action',
                                  label: action.label,
                                  action,
                                })
                              }
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0"
                            >
                              {action.kind === 'retry' ? (
                                <RotateCcw className="h-3 w-3" />
                              ) : (
                                <Play className="h-3 w-3" />
                              )}
                              {action.requiresConfirmation ? 'Confirm & run' : 'Execute'}
                            </button>
                            <button
                              type="button"
                              aria-label={`Dismiss ${action.label}`}
                              onClick={() =>
                                emitAction({
                                  type: 'execute_proposed_action',
                                  label: `Dismiss ${action.label}`,
                                  action: { ...action, kind: 'cancel' },
                                })
                              }
                              className="p-1.5 rounded border border-slate-200 dark:border-[#2A3446] text-slate-500 hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Opt-in collapsed raw trace (hidden by default) */}
          {job.rawTrace && (
            <div className="pt-1">
              <button
                type="button"
                aria-expanded={traceOpen}
                onClick={() => setTraceOpen((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-mono text-slate-500 dark:text-[#7F8C9F] hover:text-slate-900 dark:hover:text-[#E6EDF3] transition-colors"
              >
                {traceOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                Inspect harness trace ({job.events.length} events)
              </button>
              {traceOpen && (
                <pre className="mt-2 p-3 rounded border border-slate-200 dark:border-[#1F2736] bg-slate-50 dark:bg-[#0D1118] text-xs font-mono text-slate-700 dark:text-[#9BA7B8] overflow-x-auto whitespace-pre-wrap leading-relaxed">
                  {job.rawTrace}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
