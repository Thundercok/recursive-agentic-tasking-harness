import { BookmarkPlus, Check, Play } from 'lucide-react';
import { useState } from 'react';
import { hybridSearchPages } from '../engine/hybridSearch';
import { registerModule } from '../state/brickRegistry';
import type { ModuleRenderProps, UiModuleDefinition } from '../types/moduleContract';
import type { ExternalModuleData, ViewSpec } from '../types/viewSpec';

interface BenchRow {
  query: string;
  hits: number;
  topScore: string;
  latencyMs: number;
}

function LatencyBenchModuleView({ spec, host, emitAction }: ModuleRenderProps<ExternalModuleData>) {
  const [rows, setRows] = useState<BenchRow[]>([]);
  const [saved, setSaved] = useState(false);

  const runSuite = () => {
    const queries = [
      'exit code 3 refused',
      'SIGSTOP Apple Silicon MLX',
      'two-repo harness ProposedAction',
      'registerModule ViewSpec',
    ];
    const measured: BenchRow[] = queries.map((q) => {
      const t0 = performance.now();
      const hits = hybridSearchPages(host.documents, q, { limit: 4 });
      const elapsed = Number((performance.now() - t0).toFixed(2));
      return {
        query: q,
        hits: hits.length,
        topScore: hits[0] ? `${Math.round(hits[0].score * 100)}%` : '0%',
        latencyMs: elapsed,
      };
    });
    setRows(measured);
    setSaved(false);
  };

  const totalPages = host.documents.reduce((acc, d) => acc + d.pages.length, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#222A38]">
        <div className="space-y-1">
          <div className="text-xs font-mono text-slate-500 dark:text-[#7F8C9F]">
            external module · {spec.moduleId ?? 'ext.index-bench'} · mountSlot: workbench
          </div>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-[#9BA7B8]">
            Registered through <code className="text-slate-900 dark:text-[#E6EDF3]">registerModule()</code>. Inherits host design tokens and dispatches results back via <code className="text-slate-900 dark:text-[#E6EDF3]">emitAction()</code>.
          </p>
        </div>

        <button
          type="button"
          onClick={runSuite}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0"
        >
          <Play className="h-3.5 w-3.5" />
          Run local benchmark
        </button>
      </div>

      <div className="grid grid-cols-3 gap-3 text-xs font-mono tabular-nums">
        <div className="p-3 rounded-md border border-slate-200 dark:border-[#1F2736] bg-slate-50 dark:bg-[#0D1118]">
          <div className="text-slate-500 dark:text-[#7F8C9F]">Documents</div>
          <div className="text-base font-semibold text-slate-900 dark:text-[#E6EDF3] mt-0.5">
            {host.documents.length}
          </div>
        </div>
        <div className="p-3 rounded-md border border-slate-200 dark:border-[#1F2736] bg-slate-50 dark:bg-[#0D1118]">
          <div className="text-slate-500 dark:text-[#7F8C9F]">Indexed pages</div>
          <div className="text-base font-semibold text-slate-900 dark:text-[#E6EDF3] mt-0.5">
            {totalPages}
          </div>
        </div>
        <div className="p-3 rounded-md border border-slate-200 dark:border-[#1F2736] bg-slate-50 dark:bg-[#0D1118]">
          <div className="text-slate-500 dark:text-[#7F8C9F]">Avg query</div>
          <div className="text-base font-semibold text-slate-900 dark:text-[#E6EDF3] mt-0.5">
            {rows.length > 0
              ? `${(rows.reduce((s, r) => s + r.latencyMs, 0) / rows.length).toFixed(2)}ms`
              : '—'}
          </div>
        </div>
      </div>

      {rows.length > 0 ? (
        <div className="space-y-3">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#222A38] text-slate-500 dark:text-[#7F8C9F]">
                  <th className="py-2 pr-3 font-medium">Probe query</th>
                  <th className="py-2 pr-3 text-right font-medium">Hits</th>
                  <th className="py-2 pr-3 text-right font-medium">Top RRF</th>
                  <th className="py-2 text-right font-medium">Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-[#1D2433]">
                {rows.map((r) => (
                  <tr key={r.query}>
                    <td className="py-2 pr-3 text-slate-900 dark:text-[#E6EDF3]">{r.query}</td>
                    <td className="py-2 pr-3 text-right text-slate-600 dark:text-[#9BA7B8]">{r.hits}</td>
                    <td className="py-2 pr-3 text-right text-slate-600 dark:text-[#9BA7B8]">{r.topScore}</td>
                    <td className="py-2 text-right text-emerald-700 dark:text-emerald-400">
                      {r.latencyMs}ms
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSaved(true);
                emitAction({
                  type: 'save_note',
                  label: 'Save benchmark results to notes',
                  note: {
                    title: 'Local Hybrid Search Benchmark',
                    body: rows
                      .map((r) => `- "${r.query}": ${r.hits} hits, top ${r.topScore}, ${r.latencyMs}ms`)
                      .join('\n'),
                    tags: ['benchmark', 'external-module'],
                  },
                });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-[#2A3446] text-slate-800 dark:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
            >
              {saved ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <BookmarkPlus className="h-3.5 w-3.5" />}
              {saved ? 'Saved to notes' : 'Emit save_note action'}
            </button>
            <button
              type="button"
              onClick={() =>
                emitAction({
                  type: 'run_command',
                  label: 'Check RAT status',
                  command: ['status'],
                })
              }
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-[#2A3446] text-slate-700 dark:text-[#C9D3DF] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
            >
              Emit run_command (status)
            </button>
          </div>
        </div>
      ) : (
        <div className="text-xs text-slate-500 dark:text-[#7F8C9F] py-2">
          Click <span className="font-medium text-slate-800 dark:text-[#E6EDF3]">Run local benchmark</span> to measure BM25 + RRF retrieval across your indexed workspace pages.
        </div>
      )}
    </div>
  );
}

export const latencyBenchModuleDefinition: UiModuleDefinition<ExternalModuleData> = {
  id: 'ext.index-bench',
  title: 'Index & Latency Benchmarker',
  description: 'Third-party module demo measuring local BM25 + RRF retrieval latency against indexed documents.',
  version: '1.0.0',
  author: 'External SDK Demo',
  source: 'external',
  triggers: ['benchmark', 'bench', 'latency'],
  mountSlot: 'workbench',
  render: (props) => <LatencyBenchModuleView {...props} />,
  buildSpec: (input): ViewSpec<ExternalModuleData> => ({
    id: `view-mod-bench-${Date.now()}`,
    schemaVersion: 1,
    kind: 'external_module',
    moduleId: 'ext.index-bench',
    title: 'Index & Latency Benchmarker',
    subtitle: 'external module · ext.index-bench',
    mountSlot: 'workbench',
    data: {
      moduleId: 'ext.index-bench',
      query: input,
    },
    meta: {
      command: 'module:ext.index-bench',
      exitCode: 0,
      transport: 'module',
    },
  }),
};

export function createCustomDeveloperModule(
  rawId: string,
  title: string,
  trigger: string
): UiModuleDefinition<ExternalModuleData> {
  const safeId = rawId.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '-') || `ext.custom-${Date.now()}`;
  const cleanTitle = title.trim() || 'Custom External Module';
  const cleanTrigger = trigger.trim().toLowerCase() || safeId;

  const definition: UiModuleDefinition<ExternalModuleData> = {
    id: safeId,
    title: cleanTitle,
    description: `Dynamically registered developer module triggered by "${cleanTrigger}".`,
    version: '0.1.0',
    author: 'Local Developer',
    source: 'external',
    triggers: [cleanTrigger],
    mountSlot: 'workbench',
    render: ({ spec, host, emitAction }) => (
      <div className="space-y-3 text-xs">
        <div className="font-mono text-slate-500 dark:text-[#7F8C9F]">
          {safeId} · trigger: {cleanTrigger} · theme: {host.tokens.theme}
        </div>
        <p className="text-sm text-slate-800 dark:text-[#E6EDF3]">
          Mounted inside RAT adaptive host using shared surface tokens. Query payload:{' '}
          <span className="font-mono">{spec.data.query || '(direct mount)'}</span>.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              emitAction({
                type: 'save_note',
                label: `Save note from ${cleanTitle}`,
                note: {
                  title: `${cleanTitle} capture`,
                  body: `Triggered via "${cleanTrigger}" with ${host.documents.length} indexed doc(s).`,
                  tags: ['custom-module', safeId],
                },
              })
            }
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-500 transition-colors"
          >
            Save capture to RAT notes
          </button>
          <button
            type="button"
            onClick={() => emitAction({ type: 'run_command', label: 'Run status', command: ['status'] })}
            className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-[#2A3446] text-slate-800 dark:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors"
          >
            Query rat status
          </button>
        </div>
      </div>
    ),
    buildSpec: (input): ViewSpec<ExternalModuleData> => ({
      id: `view-mod-${safeId}-${Date.now()}`,
      schemaVersion: 1,
      kind: 'external_module',
      moduleId: safeId,
      title: cleanTitle,
      subtitle: `external module · ${safeId}`,
      mountSlot: 'workbench',
      data: { moduleId: safeId, query: input },
      meta: {
        command: `module:${safeId}`,
        exitCode: 0,
        transport: 'module',
      },
    }),
  };

  registerModule(definition);
  return definition;
}
