import { useRef } from 'react';
import { ToolModulesManager } from '../tools/ToolModulesManager';
import type { ExternalToolId, ExternalToolManifest } from '../tools/registry';

interface SettingsViewProps {
  onBack: () => void;
  stubMode: boolean;
  onToggleStubMode: () => void;
  onExportWorkspace: () => void;
  onImportWorkspace: (file: File) => void;
  tools: ExternalToolManifest[];
  enabledToolIds: ExternalToolId[];
  onToggleTool: (toolId: ExternalToolId) => void;
  onOpenTool: (toolId: ExternalToolId) => void;
}

export function SettingsView({
  onBack,
  stubMode,
  onToggleStubMode,
  onExportWorkspace,
  onImportWorkspace,
  tools,
  enabledToolIds,
  onToggleTool,
  onOpenTool,
}: SettingsViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div className="h-full overflow-y-auto px-6 py-6" data-testid="settings-view">
      <div className="mx-auto max-w-[600px] space-y-8">
        <div className="flex items-center justify-between border-b border-[var(--border)] pb-4">
          <h1 className="text-[16px] font-semibold text-[var(--ink)]">Settings</h1>
          <button
            type="button"
            onClick={onBack}
            className="h-7 rounded-[6px] px-2.5 text-[13px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
          >
            Done
          </button>
        </div>

        {/* Workspace backup: Export & Import */}
        <section className="space-y-3 border-b border-[var(--border)] pb-6">
          <div>
            <h2 className="text-[14px] font-semibold text-[var(--ink)]">Workspace data</h2>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              Save a backup of your projects and runs as JSON, or restore one from disk.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onExportWorkspace}
              data-testid="settings-export-button"
              className="h-8 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Export
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              data-testid="settings-import-button"
              className="h-8 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Import
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImportWorkspace(file);
                e.target.value = '';
              }}
            />
          </div>
        </section>

        {/* Stubs */}
        <section className="flex items-start justify-between gap-4 border-b border-[var(--border)] pb-6">
          <div>
            <h2 className="text-[14px] font-semibold text-[var(--ink)]">Stubs</h2>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              Use local placeholder replies instead of calling live models.
            </p>
          </div>
          <button
            type="button"
            onClick={onToggleStubMode}
            data-testid="settings-stubs-toggle"
            className={`h-8 shrink-0 rounded-[6px] px-3 text-[13px] font-medium cursor-pointer ${
              stubMode
                ? 'bg-[var(--accent)] text-white hover:opacity-90'
                : 'border border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            {stubMode ? 'Turn off' : 'Turn on'}
          </button>
        </section>

        {/* Tools */}
        <section className="space-y-3">
          <div>
            <h2 className="text-[14px] font-semibold text-[var(--ink)]">Tools</h2>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              Optional tools stay off until you enable them here.
            </p>
          </div>
          <ToolModulesManager
            tools={tools}
            enabledIds={enabledToolIds}
            onToggleTool={onToggleTool}
            onOpenTool={onOpenTool}
          />
        </section>
      </div>
    </div>
  );
}
