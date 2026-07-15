export type BuiltinExternalToolId = 'documents' | 'notes' | 'translate';
export type ExternalToolId = BuiltinExternalToolId | (string & {});

export interface ExternalToolSlashCommand {
  cmd: string;
  desc: string;
}

export interface ExternalToolManifest {
  id: ExternalToolId;
  name: string;
  shortLabel: string;
  description: string;
  version: string;
  category: 'knowledge' | 'capture' | 'language' | 'custom';
  defaultEnabled: boolean;
  slashCommands: ExternalToolSlashCommand[];
  capabilities: string[];
}

export interface ToolHostBridge {
  sendToThread: (prompt: string) => void;
  saveQuickNote: (title: string, content: string, tags?: string[]) => void;
  openTool: (toolId: ExternalToolId, initialQuery?: string) => void;
  closeTool: () => void;
  notify: (message: string) => void;
}

export const ENABLED_TOOLS_STORAGE_KEY = 'rat_desk_external_tools_v1';

export const DEFAULT_EXTERNAL_TOOLS: ExternalToolManifest[] = [
  {
    id: 'documents',
    name: 'Documents & PDF Reader',
    shortLabel: 'Docs & PDF',
    description: 'Index local PDFs and text files, run hybrid search, inspect pages, and hand excerpts into the agent thread.',
    version: '1.0.0',
    category: 'knowledge',
    defaultEnabled: true,
    slashCommands: [
      { cmd: '/docs', desc: 'Open Documents & PDF Reader tool' },
      { cmd: '/docs ', desc: 'Search indexed project documents' },
    ],
    capabilities: ['PDF parsing', 'Local hybrid search', 'Document Q&A', 'Page reader'],
  },
  {
    id: 'notes',
    name: 'Notes',
    shortLabel: 'Notes',
    description: 'Capture, search, and organize markdown notes outside the main thread and send snippets back to any agent.',
    version: '1.0.0',
    category: 'capture',
    defaultEnabled: true,
    slashCommands: [
      { cmd: '/notes', desc: 'Open Notes tool' },
      { cmd: '/note ', desc: 'Quick-save a note to the Notes tool' },
    ],
    capabilities: ['Markdown editor', 'Live preview', 'Quick capture from replies'],
  },
  {
    id: 'translate',
    name: 'Translation (EN ↔ VI)',
    shortLabel: 'Translate',
    description: 'Translate technical copy between English and Vietnamese via the local model or server bridge.',
    version: '1.0.0',
    category: 'language',
    defaultEnabled: true,
    slashCommands: [
      { cmd: '/translate', desc: 'Open EN ↔ VI Translation tool' },
      { cmd: '/translate ', desc: 'Translate text via Translation tool' },
    ],
    capabilities: ['English ↔ Vietnamese', 'Local Ollama or Gemini bridge', 'History'],
  },
];

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export function getDefaultEnabledToolIds(
  tools: ExternalToolManifest[] = DEFAULT_EXTERNAL_TOOLS
): ExternalToolId[] {
  return tools.filter((t) => t.defaultEnabled).map((t) => t.id);
}

export function loadEnabledToolIds(
  storage?: StorageLike | null,
  tools: ExternalToolManifest[] = DEFAULT_EXTERNAL_TOOLS
): ExternalToolId[] {
  const validIds = new Set(tools.map((t) => t.id));
  const fallback = getDefaultEnabledToolIds(tools);
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store) return fallback;
  try {
    const raw = store.getItem(ENABLED_TOOLS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return fallback;
    return parsed.filter(
      (id): id is ExternalToolId => typeof id === 'string' && validIds.has(id)
    );
  } catch {
    return fallback;
  }
}

export function saveEnabledToolIds(
  ids: ExternalToolId[],
  storage?: StorageLike | null
): void {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store) return;
  try {
    store.setItem(ENABLED_TOOLS_STORAGE_KEY, JSON.stringify(Array.from(new Set(ids))));
  } catch {
    // ignore storage quota errors
  }
}

export function toggleToolEnabled(
  enabledIds: ExternalToolId[],
  toolId: ExternalToolId
): ExternalToolId[] {
  if (enabledIds.includes(toolId)) {
    return enabledIds.filter((id) => id !== toolId);
  }
  return [...enabledIds, toolId];
}

export function getEnabledToolManifests(
  tools: ExternalToolManifest[],
  enabledIds: ExternalToolId[]
): ExternalToolManifest[] {
  const activeSet = new Set(enabledIds);
  return tools.filter((t) => activeSet.has(t.id));
}

export function getEnabledToolSlashHints(
  tools: ExternalToolManifest[],
  enabledIds: ExternalToolId[]
): ExternalToolSlashCommand[] {
  return getEnabledToolManifests(tools, enabledIds).flatMap((t) => t.slashCommands);
}

export interface MatchedToolCommand {
  toolId: ExternalToolId;
  command: string;
  arg: string;
}

export function matchExternalToolSlashCommand(
  input: string,
  tools: ExternalToolManifest[],
  enabledIds: ExternalToolId[]
): MatchedToolCommand | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return null;

  const lower = trimmed.toLowerCase();
  const enabledTools = getEnabledToolManifests(tools, enabledIds);

  for (const tool of enabledTools) {
    for (const entry of tool.slashCommands) {
      const cmdClean = entry.cmd.trim().toLowerCase();
      if (lower === cmdClean) {
        return { toolId: tool.id, command: cmdClean, arg: '' };
      }
      // "/note" then Shift+Enter or a tab is the same command as "/note ".
      if (lower.startsWith(cmdClean) && /\s/.test(lower.charAt(cmdClean.length))) {
        return {
          toolId: tool.id,
          command: cmdClean,
          arg: trimmed.slice(cmdClean.length).trim(),
        };
      }
    }
  }
  return null;
}
