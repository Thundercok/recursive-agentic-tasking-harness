import { Check } from 'lucide-react';
import { useState } from 'react';
import type { ModuleRenderProps } from '../types/moduleContract';
import type { CodeReviewData, ReviewLens } from '../types/viewSpec';

const SEVERITY_TEXT: Record<string, string> = {
  high: 'text-red-600 dark:text-red-400',
  medium: 'text-amber-600 dark:text-amber-400',
  low: 'text-blue-600 dark:text-blue-400',
  info: 'text-slate-500 dark:text-[#8B98AB]',
};

export function CodeReviewView({ spec, emitAction }: ModuleRenderProps<CodeReviewData>) {
  const { target, summary, lenses, findings, proposedActions } = spec.data;
  const [activeLens, setActiveLens] = useState<ReviewLens | 'all'>('all');

  const visibleFindings =
    activeLens === 'all' ? findings : findings.filter((f) => f.lens === activeLens);

  return (
    <div className="space-y-4">
      <div className="space-y-2 pb-3 border-b border-slate-200 dark:border-[#222A38]">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="text-sm font-medium text-slate-900 dark:text-[#E6EDF3]">{summary}</div>
          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-[#7F8C9F]">
            target: {target}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1 pt-1">
          <button
            type="button"
            onClick={() => setActiveLens('all')}
            className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
              activeLens === 'all'
                ? 'bg-slate-900 text-white dark:bg-[#E6EDF3] dark:text-[#0B0E14] font-medium'
                : 'text-slate-600 dark:text-[#9BA7B8] hover:bg-slate-100 dark:hover:bg-[#1B2332]'
            }`}
          >
            All ({findings.length})
          </button>
          {lenses.map((lens) => {
            const count = findings.filter((f) => f.lens === lens).length;
            return (
              <button
                key={lens}
                type="button"
                onClick={() => setActiveLens(lens)}
                className={`px-2.5 py-1 text-xs rounded capitalize transition-colors whitespace-nowrap shrink-0 ${
                  activeLens === lens
                    ? 'bg-slate-900 text-white dark:bg-[#E6EDF3] dark:text-[#0B0E14] font-medium'
                    : 'text-slate-600 dark:text-[#9BA7B8] hover:bg-slate-100 dark:hover:bg-[#1B2332]'
                }`}
              >
                {lens} ({count})
              </button>
            );
          })}
        </div>
      </div>

      <div className="divide-y divide-slate-200 dark:divide-[#222A38]">
        {visibleFindings.map((finding) => (
          <div key={finding.id} className="py-3.5 space-y-2 first:pt-0">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                <span className={`font-semibold uppercase ${SEVERITY_TEXT[finding.severity] ?? ''}`}>
                  {finding.severity}
                </span>
                <span className="text-slate-400 dark:text-[#556275]" aria-hidden="true">·</span>
                <span className="text-slate-600 dark:text-[#9BA7B8]">{finding.lens}</span>
                <span className="text-slate-400 dark:text-[#556275]" aria-hidden="true">·</span>
                <span className="text-slate-900 dark:text-[#E6EDF3]">
                  {finding.file}:{finding.line}
                </span>
              </div>
            </div>

            <div className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              {finding.title}
            </div>
            <p className="text-xs leading-relaxed text-slate-600 dark:text-[#9BA7B8]">
              {finding.detail}
            </p>

            {finding.diff && (
              <pre className="p-2.5 rounded border border-slate-200 dark:border-[#1F2736] bg-slate-50 dark:bg-[#0D1118] text-xs font-mono overflow-x-auto leading-relaxed">
                {finding.diff.split('\n').map((line, i) => (
                  <div
                    key={i}
                    className={
                      line.startsWith('+')
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : line.startsWith('-')
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-slate-700 dark:text-[#C9D3DF]'
                    }
                  >
                    {line}
                  </div>
                ))}
              </pre>
            )}

            <div className="text-xs text-slate-700 dark:text-[#C9D3DF]">
              <span className="font-medium text-slate-900 dark:text-[#E6EDF3]">Next step:</span>{' '}
              {finding.suggestion}
            </div>
          </div>
        ))}
      </div>

      {proposedActions.length > 0 && (
        <div className="pt-3 border-t border-slate-200 dark:border-[#222A38] flex flex-wrap items-center gap-2">
          {proposedActions.map((act) => {
            const done = act.status === 'executed';
            return (
              <button
                key={act.id}
                type="button"
                disabled={done}
                onClick={() =>
                  emitAction({
                    type: 'execute_proposed_action',
                    label: act.label,
                    action: act,
                  })
                }
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  done
                    ? 'border border-emerald-500/40 text-emerald-700 dark:text-emerald-400 bg-emerald-500/10'
                    : 'border border-slate-200 dark:border-[#2A3446] text-slate-800 dark:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#1B2332]'
                }`}
              >
                {done && <Check className="h-3.5 w-3.5" />}
                {done ? `${act.label} (done)` : act.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
