import { Maximize2, Pin, PinOff, X } from 'lucide-react';
import { brickRegistry } from '../state/brickRegistry';
import type { ModuleActionEvent, ModuleHostContext } from '../types/moduleContract';
import type { ViewSpec } from '../types/viewSpec';

interface AdaptiveHostProps {
  spec: ViewSpec;
  slot: 'inline' | 'workbench';
  host: ModuleHostContext;
  pinned?: boolean;
  onOpenInWorkbench?: (spec: ViewSpec) => void;
  onTogglePin?: () => void;
  onClose?: () => void;
  emitAction: (event: ModuleActionEvent) => void;
}

export function AdaptiveHost({
  spec,
  slot,
  host,
  pinned = false,
  onOpenInWorkbench,
  onTogglePin,
  onClose,
  emitAction,
}: AdaptiveHostProps) {
  const renderer = brickRegistry.resolveRenderer(spec);
  const meta = spec.meta;

  return (
    <section
      aria-label={spec.title}
      className={
        slot === 'workbench'
          ? 'h-full flex flex-col bg-white dark:bg-[#11161F] border-l border-slate-200 dark:border-[#222A38] rat-pane-in'
          : 'rounded-lg border border-slate-200 dark:border-[#222A38] bg-white dark:bg-[#11161F] overflow-hidden rat-enter'
      }
    >
      <header className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-200 dark:border-[#222A38] bg-slate-50/70 dark:bg-[#141A24] shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-[#E6EDF3] truncate">
              {spec.title}
            </h3>
            {meta?.refused && (
              <span className="text-xs font-mono font-semibold text-amber-700 dark:text-amber-400 shrink-0">
                exit 3
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-[#7F8C9F] mt-0.5">
            {meta?.schema && <span>{meta.schema}</span>}
            {meta?.command && (
              <>
                {meta.schema && <span aria-hidden="true">·</span>}
                <span className="truncate max-w-[200px]">{meta.command}</span>
              </>
            )}
            {typeof meta?.exitCode === 'number' && !meta.refused && (
              <>
                <span aria-hidden="true">·</span>
                <span>exit {meta.exitCode}</span>
              </>
            )}
            {typeof meta?.latencyMs === 'number' && (
              <>
                <span aria-hidden="true">·</span>
                <span>{meta.latencyMs}ms</span>
              </>
            )}
            {meta?.transport && (
              <>
                <span aria-hidden="true">·</span>
                <span>{meta.transport}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {slot === 'inline' && onOpenInWorkbench && (
            <button
              type="button"
              aria-label={`Open ${spec.title} in workbench`}
              onClick={() => onOpenInWorkbench(spec)}
              className="p-1.5 rounded text-slate-500 dark:text-[#8B98AB] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-200/70 dark:hover:bg-[#1E2636] transition-colors"
              title="Open in workbench pane"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}
          {slot === 'workbench' && onTogglePin && (
            <button
              type="button"
              aria-label={pinned ? 'Unpin workbench pane' : 'Pin workbench pane'}
              onClick={onTogglePin}
              className={`p-1.5 rounded transition-colors ${
                pinned
                  ? 'text-blue-600 dark:text-blue-400 bg-blue-500/10'
                  : 'text-slate-500 dark:text-[#8B98AB] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-200/70 dark:hover:bg-[#1E2636]'
              }`}
              title={pinned ? 'Unpin pane' : 'Pin pane'}
            >
              {pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
            </button>
          )}
          {slot === 'workbench' && onClose && (
            <button
              type="button"
              aria-label="Close workbench pane"
              onClick={onClose}
              className="p-1.5 rounded text-slate-500 dark:text-[#8B98AB] hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-200/70 dark:hover:bg-[#1E2636] transition-colors"
              title="Close pane (Esc)"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      <div className={slot === 'workbench' ? 'flex-1 overflow-y-auto p-4' : 'p-4'}>
        {renderer ? (
          renderer({ spec, host, emitAction })
        ) : (
          <div className="space-y-2 text-xs text-slate-600 dark:text-[#9BA7B8]">
            <div>
              No registered renderer found for ViewSpec kind <code className="font-mono">{spec.kind}</code>
              {spec.moduleId ? ` (${spec.moduleId})` : ''}.
            </div>
            <pre className="p-2.5 rounded border border-slate-200 dark:border-[#1F2736] bg-slate-50 dark:bg-[#0D1118] font-mono overflow-x-auto">
              {JSON.stringify(spec.data, null, 2)}
            </pre>
          </div>
        )}
      </div>
    </section>
  );
}
