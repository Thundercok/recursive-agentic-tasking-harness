import { FileText, Plus, Trash2, Upload, X } from 'lucide-react';
import { useState } from 'react';
import type { BridgeHealth } from '../state/useWorkspaceStore';
import type { UiModuleDefinition } from '../types/moduleContract';
import type { WorkspaceDocument } from '../types/viewSpec';
import { createCustomDeveloperModule } from './ExternalModuleDemo';

interface ModulesDrawerProps {
  open: boolean;
  onClose: () => void;
  documents: WorkspaceDocument[];
  onUploadClick: () => void;
  onOpenDocument: (doc: WorkspaceDocument) => void;
  onRemoveDocument: (docId: string) => void;
  modules: UiModuleDefinition<any>[];
  onMountModule: (mod: UiModuleDefinition<any>) => void;
  onRunCommand: (argv: string[]) => void;
  bridgeHealth: BridgeHealth;
}

export function ModulesDrawer({
  open,
  onClose,
  documents,
  onUploadClick,
  onOpenDocument,
  onRemoveDocument,
  modules,
  onMountModule,
  onRunCommand,
  bridgeHealth,
}: ModulesDrawerProps) {
  const [modId, setModId] = useState('');
  const [modTitle, setModTitle] = useState('');
  const [modTrigger, setModTrigger] = useState('');
  const [registerNotice, setRegisterNotice] = useState<string | null>(null);

  if (!open) return null;

  const handleRegister = (e: React.FormEvent) => {
    e.preventDefault();
    if (!modTitle.trim() || !modTrigger.trim()) return;
    const created = createCustomDeveloperModule(
      modId || `ext.${modTrigger.trim().toLowerCase()}`,
      modTitle,
      modTrigger
    );
    setModId('');
    setModTitle('');
    setModTrigger('');
    setRegisterNotice(`Registered ${created.id} (trigger: "${created.triggers[0]}")`);
    setTimeout(() => setRegisterNotice(null), 3000);
  };

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/45"
      role="dialog"
      aria-modal="true"
      aria-label="Workspace modules and documents"
    >
      <div className="flex-1" onClick={onClose} aria-hidden="true" />
      <aside className="w-full max-w-md h-full bg-white dark:bg-[#11161F] border-l border-slate-200 dark:border-[#222A38] flex flex-col rat-pane-in">
        <header className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-[#222A38]">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Workspace & Modules
            </h2>
            <p className="text-xs font-mono text-slate-500 dark:text-[#7F8C9F]">
              indexed files · adaptive registry · transport
            </p>
          </div>
          <button
            type="button"
            aria-label="Close workspace drawer"
            onClick={onClose}
            className="p-1.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-4 space-y-6">
          {/* Indexed Documents */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-[#E6EDF3]">
                Indexed Documents ({documents.length})
              </h3>
              <button
                type="button"
                onClick={onUploadClick}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded border border-slate-200 dark:border-[#2A3446] text-slate-800 dark:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="h-3 w-3" />
                Add PDF / MD / TXT
              </button>
            </div>

            <div className="divide-y divide-slate-200 dark:divide-[#222A38] border-y border-slate-200 dark:border-[#222A38]">
              {documents.length === 0 ? (
                <div className="py-3 text-xs text-slate-500 dark:text-[#7F8C9F]">
                  No files indexed yet. Drop any PDF, Markdown, or text file onto the chat window.
                </div>
              ) : (
                documents.map((doc) => (
                  <div key={doc.id} className="py-2.5 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onOpenDocument(doc);
                        onClose();
                      }}
                      className="min-w-0 flex-1 text-left group"
                    >
                      <div className="flex items-center gap-1.5 text-xs font-medium text-slate-900 dark:text-[#E6EDF3] group-hover:text-blue-600 dark:group-hover:text-blue-400 truncate">
                        <FileText className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                        <span className="truncate">{doc.name}</span>
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-[#7F8C9F] pl-5">
                        {doc.kind.toUpperCase()} · {doc.pages.length} pages · {doc.category}
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${doc.name}`}
                      onClick={() => onRemoveDocument(doc.id)}
                      className="p-1.5 rounded text-slate-400 hover:text-red-500 transition-colors"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Registered External & Developer Modules */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-[#E6EDF3]">
                Registered UI Modules ({modules.length})
              </h3>
              <span className="text-[11px] font-mono text-slate-500 dark:text-[#7F8C9F]">
                brickRegistry
              </span>
            </div>

            <div className="divide-y divide-slate-200 dark:divide-[#222A38] border-y border-slate-200 dark:border-[#222A38]">
              {modules.map((mod) => (
                <div key={mod.id} className="py-2.5 flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-medium text-slate-900 dark:text-[#E6EDF3]">
                      {mod.title}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-[#7F8C9F]">
                      {mod.id} · slot: {mod.mountSlot} · triggers: {mod.triggers.join(', ')}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-[#9BA7B8] leading-snug">
                      {mod.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onMountModule(mod);
                      onClose();
                    }}
                    className="px-2.5 py-1 text-xs font-medium rounded border border-slate-200 dark:border-[#2A3446] text-slate-800 dark:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
                  >
                    Mount
                  </button>
                </div>
              ))}
            </div>

            {/* Live Developer Module Registration Sandbox */}
            <form
              onSubmit={handleRegister}
              className="p-3 rounded-md border border-slate-200 dark:border-[#222A38] bg-slate-50 dark:bg-[#0D1118] space-y-2"
            >
              <div className="text-xs font-medium text-slate-900 dark:text-[#E6EDF3]">
                Register live developer module
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={modTitle}
                  onChange={(e) => setModTitle(e.target.value)}
                  placeholder="Module title (e.g. Git Diff)"
                  aria-label="New module title"
                  className="px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-[#2A3446] bg-white dark:bg-[#11161F] text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-blue-500"
                />
                <input
                  type="text"
                  value={modTrigger}
                  onChange={(e) => setModTrigger(e.target.value)}
                  placeholder="Chat trigger (e.g. release)"
                  aria-label="New module chat trigger"
                  className="px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-[#2A3446] bg-white dark:bg-[#11161F] text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <input
                  type="text"
                  value={modId}
                  onChange={(e) => setModId(e.target.value)}
                  placeholder="Optional ID (ext.release)"
                  aria-label="Optional module ID"
                  className="flex-1 px-2.5 py-1.5 text-xs font-mono rounded border border-slate-200 dark:border-[#2A3446] bg-white dark:bg-[#11161F] text-slate-900 dark:text-[#E6EDF3] focus:outline-none focus:border-blue-500"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="h-3 w-3" />
                  Register
                </button>
              </div>
              {registerNotice && (
                <div className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400">
                  {registerNotice}
                </div>
              )}
            </form>
          </section>

          {/* Direct Local CLI & Transport Boundary */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-[#E6EDF3]">
              Local Engine & Harness Boundary
            </h3>
            <div className="text-xs font-mono space-y-1.5 text-slate-600 dark:text-[#9BA7B8]">
              <div className="flex justify-between gap-2">
                <span>Python CLI bridge</span>
                <span className="text-slate-900 dark:text-[#E6EDF3]">
                  {bridgeHealth.hasPythonBridge ? bridgeHealth.pythonRunner : 'TS fallback'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>External harness repo</span>
                <span className="text-slate-900 dark:text-[#E6EDF3]">
                  {bridgeHealth.hasExternalHarness ? 'HARNESS_API_URL connected' : 'local adapter'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>CLI schema</span>
                <span className="text-slate-900 dark:text-[#E6EDF3]">rat.cli/1 (exit 0/1/2/3)</span>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5 pt-1">
              {[
                { label: 'runs status', argv: ['runs', 'status'] },
                { label: 'review', argv: ['review'] },
                { label: 'label', argv: ['label'] },
                { label: 'tool list', argv: ['tool', 'list'] },
                { label: 'tasks', argv: ['tasks'] },
              ].map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => {
                    onRunCommand(item.argv);
                    onClose();
                  }}
                  className="px-2.5 py-1 text-xs font-mono rounded border border-slate-200 dark:border-[#2A3446] text-slate-700 dark:text-[#C9D3DF] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
                >
                  {item.label}
                </button>
              ))}
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
