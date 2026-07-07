import type { ReactNode } from 'react';
import type { ProposedAction, SmartNote, ViewSpec, WorkspaceDocument } from './viewSpec';

export type ModuleMountSlot = 'inline' | 'workbench' | 'drawer';

export interface HostThemeTokens {
  theme: 'dark' | 'light';
  surfaceClass: string;
  borderClass: string;
  textPrimaryClass: string;
  textMutedClass: string;
  monoClass: string;
}

export interface ModuleActionEvent {
  type:
    | 'run_command'
    | 'open_view'
    | 'save_note'
    | 'open_document'
    | 'send_chat'
    | 'escalate_harness'
    | 'execute_proposed_action';
  label: string;
  command?: string[];
  viewSpec?: ViewSpec;
  note?: Omit<SmartNote, 'id' | 'createdAt'>;
  docId?: string;
  pageNumber?: number;
  highlightTerms?: string[];
  chatMessage?: string;
  action?: ProposedAction;
}

export interface ModuleHostContext {
  documents: WorkspaceDocument[];
  notes: SmartNote[];
  activeViewId: string | null;
  tokens: HostThemeTokens;
}

export interface ModuleRenderProps<TData = Record<string, unknown>> {
  spec: ViewSpec<TData>;
  host: ModuleHostContext;
  emitAction: (event: ModuleActionEvent) => void;
}

export interface UiModuleDefinition<TData = Record<string, unknown>> {
  id: string;
  title: string;
  description: string;
  version: string;
  author: string;
  source: 'builtin' | 'external';
  triggers: string[];
  mountSlot: ModuleMountSlot;
  render: (props: ModuleRenderProps<TData>) => ReactNode;
  buildSpec?: (input: string, context: ModuleHostContext) => ViewSpec<TData>;
}
