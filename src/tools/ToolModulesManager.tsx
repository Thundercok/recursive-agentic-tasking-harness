import { ArrowUpRight, BookOpen, Languages, Puzzle, StickyNote } from 'lucide-react';
import type { ExternalToolId, ExternalToolManifest } from './registry';

interface ToolModulesManagerProps {
  tools: ExternalToolManifest[];
  enabledIds: ExternalToolId[];
  onToggleTool: (toolId: ExternalToolId) => void;
  onOpenTool: (toolId: ExternalToolId) => void;
}

function ToolIcon({ id }: { id: ExternalToolId }) {
  if (id === 'documents') return <BookOpen className="h-4 w-4 text-[var(--accent)]" />;
  if (id === 'notes') return <StickyNote className="h-4 w-4 text-[var(--accent)]" />;
  if (id === 'translate') return <Languages className="h-4 w-4 text-[var(--accent)]" />;
  return <Puzzle className="h-4 w-4 text-[var(--accent)]" />;
}

export function ToolModulesManager({
  tools,
  enabledIds,
  onToggleTool,
  onOpenTool,
}: ToolModulesManagerProps) {
  const enabledSet = new Set(enabledIds);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:p-5 space-y-4">
      <div className="space-y-1 border-b border-[var(--hairline)] pb-3">
        <p className="text-[13.5px] font-medium text-[var(--ink)]">
          External Tool Modules
        </p>
        <p className="text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
          External tools stay isolated from the core agentic desk until enabled. Disabled tools are removed from the sidebar, command palette, and slash suggestions.
        </p>
      </div>

      <div className="space-y-2.5">
        {tools.map((tool) => {
          const enabled = enabledSet.has(tool.id);
          return (
            <div
              key={tool.id}
              data-testid={`tool-module-card-${tool.id}`}
              className="rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-3.5 space-y-2.5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2.5">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)]">
                    <ToolIcon id={tool.id} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-[13.5px] font-semibold text-[var(--ink)]">
                        {tool.name}
                      </h3>
                      <span className="font-mono-tabular text-[11px] text-[var(--muted)]">
                        v{tool.version}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                      {tool.description}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  aria-label={`${tool.name} tool`}
                  data-testid={`tool-toggle-${tool.id}`}
                  onClick={() => onToggleTool(tool.id)}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                    enabled
                      ? 'border-[var(--accent)] bg-[var(--accent)]'
                      : 'border-[var(--border-ink)] bg-[var(--bg-elevated)]'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform duration-150 ${
                      enabled ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--hairline)] pt-2 text-[11.5px]">
                <span className="font-mono-tabular text-[11px] text-[var(--muted)]">
                  {Array.from(new Set(tool.slashCommands.map((c) => c.cmd.trim()))).join(' · ')}
                </span>

                {enabled ? (
                  <button
                    type="button"
                    data-testid={`tool-open-${tool.id}`}
                    onClick={() => onOpenTool(tool.id)}
                    className="inline-flex items-center gap-1 font-medium text-[var(--accent)] hover:underline cursor-pointer whitespace-nowrap"
                  >
                    <span>Open tool</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                ) : (
                  <span className="text-[var(--muted)]">Disabled</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
