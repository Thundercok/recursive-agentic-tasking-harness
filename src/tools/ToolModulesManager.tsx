import type { ExternalToolId, ExternalToolManifest } from './registry';

interface ToolModulesManagerProps {
  tools: ExternalToolManifest[];
  enabledIds: ExternalToolId[];
  onToggleTool: (toolId: ExternalToolId) => void;
  onOpenTool: (toolId: ExternalToolId) => void;
}

export function ToolModulesManager({
  tools,
  enabledIds,
  onToggleTool,
  onOpenTool,
}: ToolModulesManagerProps) {
  const enabledSet = new Set(enabledIds);

  if (tools.length === 0) {
    return <p className="text-[13px] text-[var(--muted)]">No optional tools installed.</p>;
  }

  return (
    <div className="divide-y divide-[var(--border)]">
      {tools.map((tool) => {
        const enabled = enabledSet.has(tool.id);
        return (
          <div
            key={tool.id}
            data-testid={`tool-module-card-${tool.id}`}
            className="flex items-start justify-between gap-4 py-3.5 first:pt-0"
          >
            <div className="min-w-0">
              <div className="text-[14px] font-medium text-[var(--ink)]">{tool.name}</div>
              <p className="mt-0.5 text-[13px] text-[var(--muted)]">{tool.description}</p>
              {enabled && (
                <button
                  type="button"
                  data-testid={`tool-open-${tool.id}`}
                  onClick={() => onOpenTool(tool.id)}
                  className="mt-1.5 text-[12px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                >
                  Open
                </button>
              )}
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label={`${tool.name} tool`}
              data-testid={`tool-toggle-${tool.id}`}
              onClick={() => onToggleTool(tool.id)}
              className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                enabled
                  ? 'border-[var(--accent)] bg-[var(--accent)]'
                  : 'border-[var(--border)] bg-[var(--bg-subtle)]'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform duration-150 ${
                  enabled ? 'translate-x-4' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
        );
      })}
    </div>
  );
}
