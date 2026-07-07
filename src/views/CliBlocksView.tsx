import { ShieldAlert, Terminal } from 'lucide-react';
import type { ModuleRenderProps } from '../types/moduleContract';
import type { CliBlocksData } from '../types/viewSpec';

export function CliBlocksView({ spec, emitAction }: ModuleRenderProps<CliBlocksData>) {
  const { envelope } = spec.data;
  const blocks = envelope.view?.blocks ?? [];

  return (
    <div className="space-y-4">
      {envelope.exit_code === 3 && (
        <div
          role="alert"
          className="p-3.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200 space-y-1"
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" />
            Refused on purpose (exit_code 3)
          </div>
          <p className="text-xs leading-relaxed">
            {envelope.refusal_reason ?? 'Command blocked by deterministic RAT safety guard.'}
          </p>
        </div>
      )}

      {blocks.map((block, idx) => {
        const data = block.data ?? {};

        if (block.type === 'summary') {
          const title = String(data.title ?? '');
          const text = String(data.text ?? '');
          return (
            <div key={idx} className="space-y-1">
              {title && (
                <h4 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
                  {title}
                </h4>
              )}
              {text && (
                <p className="text-xs leading-relaxed text-slate-600 dark:text-[#9BA7B8] whitespace-pre-wrap">
                  {text}
                </p>
              )}
            </div>
          );
        }

        if (block.type === 'table' || block.type === 'rows') {
          const headers = (data.headers ?? data.table_headers ?? []) as string[];
          const rows = (data.rows ?? data.table_rows ?? []) as Array<Array<unknown>>;
          return (
            <div key={idx} className="overflow-x-auto border-t border-slate-200 dark:border-[#222A38]">
              <table className="w-full text-left border-collapse text-xs">
                {headers.length > 0 && (
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#222A38] text-slate-500 dark:text-[#7F8C9F]">
                      {headers.map((h, i) => (
                        <th key={i} className="py-2 pr-3 font-medium whitespace-nowrap">
                          {String(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                )}
                <tbody className="divide-y divide-slate-200/70 dark:divide-[#1D2433]">
                  {rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={Math.max(1, headers.length)}
                        className="py-2.5 text-slate-500 dark:text-[#7F8C9F]"
                      >
                        No rows returned.
                      </td>
                    </tr>
                  ) : (
                    rows.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-slate-50 dark:hover:bg-[#161D29]">
                        {row.map((cell, cIdx) => (
                          <td
                            key={cIdx}
                            className={`py-2 pr-3 ${
                              cIdx === 0
                                ? 'font-mono text-slate-900 dark:text-[#E6EDF3]'
                                : 'text-slate-600 dark:text-[#9BA7B8]'
                            }`}
                          >
                            {String(cell ?? '')}
                          </td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          );
        }

        if (block.type === 'details') {
          const title = String(data.title ?? 'Details');
          const content = String(data.content ?? '');
          return (
            <div key={idx} className="space-y-1.5">
              <div className="text-xs font-medium text-slate-500 dark:text-[#7F8C9F]">{title}</div>
              <pre className="p-3 rounded border border-slate-200 dark:border-[#1F2736] bg-slate-50 dark:bg-[#0D1118] text-xs font-mono text-slate-800 dark:text-[#C9D3DF] overflow-x-auto whitespace-pre-wrap">
                {content}
              </pre>
            </div>
          );
        }

        if (block.type === 'actions') {
          const commands = (data.commands ?? []) as Array<{ label: string; argv: string[] }>;
          if (commands.length === 0) return null;
          return (
            <div key={idx} className="flex flex-wrap items-center gap-2 pt-1">
              {commands.map((cmd, cIdx) => (
                <button
                  key={cIdx}
                  type="button"
                  onClick={() =>
                    emitAction({
                      type: 'run_command',
                      label: cmd.label,
                      command: cmd.argv,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-[#2A3446] text-slate-800 dark:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
                >
                  <Terminal className="h-3 w-3 text-slate-500 dark:text-[#7F8C9F]" />
                  {cmd.label}
                </button>
              ))}
            </div>
          );
        }

        return null;
      })}
    </div>
  );
}
