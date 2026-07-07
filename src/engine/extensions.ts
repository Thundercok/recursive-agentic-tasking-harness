import type { SmartNote, WorkspaceDocument, WorkspaceTab } from '../types';
import type { CaseReport } from './caseContract';

export interface ExtensionContext {
  documents: WorkspaceDocument[];
  selectedDocId?: string | null;
  notes?: SmartNote[];
  preferredAgent?: string | null;
  fetchImpl?: typeof fetch;
}

export interface ExtensionMatch {
  matched: true;
  payload: string;
  label?: string;
}

export interface ExtensionTableRow {
  cells: string[];
}

export interface ExtensionCardItem {
  title: string;
  body: string;
  meta?: string;
}

export interface ExtensionActionItem {
  id: string;
  kind: 'save_note' | 'run_command' | 'open_view';
  label: string;
  description?: string;
  command?: string;
  noteTitle?: string;
  noteContent?: string;
  tab?: WorkspaceTab;
}

export interface ExtensionActionCardSpec {
  targetAgent: string;
  status: 'running' | 'completed' | 'fallback';
  outcome: string;
  rationale?: string[];
  boundaryNote?: string;
  actions: ExtensionActionItem[];
  caseReport?: CaseReport;
}

export interface ExtensionViewSpec {
  kind: 'cards' | 'table' | 'markdown' | 'action_card';
  title: string;
  subtitle?: string;
  badge?: string;
  columns?: string[];
  rows?: ExtensionTableRow[];
  cards?: ExtensionCardItem[];
  markdown?: string;
  actionCard?: ExtensionActionCardSpec;
}

export interface ExtensionRunResult<TPayload = unknown> {
  extensionId: string;
  extensionLabel: string;
  viewSpec: ExtensionViewSpec;
  payload: TPayload;
  voiceLine?: string;
  traceLabel?: string;
  error?: string;
}

export interface DeskExtension<TPayload = unknown> {
  id: string;
  label: string;
  toolTag: string;
  match: (input: string, ctx?: Partial<ExtensionContext>) => ExtensionMatch | null;
  run: (input: string, ctx: ExtensionContext) => Promise<ExtensionRunResult<TPayload>>;
}

export interface ResolvedExtension {
  extension: DeskExtension;
  payload: string;
  label: string;
}

const registry = new Map<string, DeskExtension>();

/**
 * Register (or update) a dynamic extension/agent in RAT Desk.
 */
export function registerExtension<TPayload = unknown>(ext: DeskExtension<TPayload>): void {
  registry.set(ext.id, ext as DeskExtension);
}

/**
 * Remove a registered extension by id (useful for testing or dynamic unloading).
 */
export function unregisterExtension(id: string): boolean {
  return registry.delete(id);
}

/**
 * Look up a registered extension by id.
 */
export function getExtension(id: string): DeskExtension | undefined {
  return registry.get(id);
}

/**
 * Return all currently registered extensions in registration order.
 */
export function listExtensions(): DeskExtension[] {
  return Array.from(registry.values());
}

/**
 * Resolve the first registered extension matching user input and optional workspace context.
 */
export function resolveExtension(
  input: string,
  ctx?: Partial<ExtensionContext>
): ResolvedExtension | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  for (const ext of registry.values()) {
    const match = ext.match(trimmed, ctx);
    if (match?.matched) {
      return {
        extension: ext,
        payload: match.payload,
        label: match.label ?? ext.label,
      };
    }
  }
  return null;
}
