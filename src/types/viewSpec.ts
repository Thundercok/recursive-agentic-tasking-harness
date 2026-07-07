export type RatExitCode = 0 | 1 | 2 | 3;

export type RatTransportSource = 'python-cli' | 'local-engine' | 'harness' | 'module';

export type KernelBlockType =
  | 'summary'
  | 'table'
  | 'rows'
  | 'resource'
  | 'input_form'
  | 'actions'
  | 'details';

export interface KernelViewBlock {
  type: KernelBlockType | string;
  data: Record<string, unknown>;
}

export interface KernelViewSpec {
  schema_version: number;
  artifact_id: string;
  revision: number;
  title: string;
  blocks: KernelViewBlock[];
}

export interface RatCliEnvelope<TData = unknown> {
  schema: 'rat.cli/1';
  command: string | null;
  argv: string[];
  ok: boolean;
  exit_code: RatExitCode;
  data: TData;
  view: KernelViewSpec;
  latency_ms?: number;
  transport?: RatTransportSource;
  refusal_reason?: string;
}

export interface DocumentPage {
  pageNumber: number;
  heading?: string;
  text: string;
}

export interface WorkspaceDocument {
  id: string;
  name: string;
  kind: 'pdf' | 'md' | 'txt' | 'json';
  sizeBytes: number;
  addedAt: string;
  category: string;
  path?: string;
  pages: DocumentPage[];
}

export interface Citation {
  docId: string;
  docName: string;
  pageNumber: number;
  heading?: string;
  snippet: string;
  score?: number;
  matchedTerms?: string[];
}

export interface SearchHit {
  docId: string;
  docName: string;
  pageNumber: number;
  heading?: string;
  snippet: string;
  score: number;
  bm25Score: number;
  semanticScore: number;
  matchedTerms: string[];
}

export interface VerificationResult {
  passed: boolean;
  matchRatio: number;
  matchedClaims: number;
  totalClaims: number;
  label: string;
}

export interface RunStep {
  name: string;
  started: string;
  duration_s: number | null;
  status: 'done' | 'active' | 'pending';
}

export interface RunProcess {
  pid: number;
  ppid: number;
  stat: string;
  command: string;
}

export interface RunInfo {
  name: string;
  repo: string;
  current: string;
  done: boolean;
  paused: boolean;
  elapsed_s: number;
  eta_s: number | null;
  eta_source: 'progress' | 'steps' | 'none';
  overdue?: boolean;
  progress?: {
    done: number;
    total: number;
    file: string;
  };
  steps: RunStep[];
  jobs: RunProcess[];
  log_path?: string;
  lock_state?: {
    labelDeskLocked: boolean;
    reason: string;
  };
}

export type ReviewSeverity = 'high' | 'medium' | 'low' | 'info';
export type ReviewLens = 'correctness' | 'security' | 'performance' | 'architecture';

export interface ReviewFinding {
  id: string;
  lens: ReviewLens;
  severity: ReviewSeverity;
  file: string;
  line: number;
  title: string;
  detail: string;
  diff?: string;
  suggestion: string;
}

export interface SmartNote {
  id: string;
  title: string;
  body: string;
  sourceDocId?: string;
  sourceDocName?: string;
  sourcePage?: number;
  createdAt: string;
  tags: string[];
}

export interface TranslationGlossaryItem {
  source: string;
  target: string;
  note?: string;
}

export interface TranslationPayload {
  direction: 'en-vi' | 'vi-en';
  sourceText: string;
  translatedText: string;
  glossary: TranslationGlossaryItem[];
}

export type ProposedActionKind =
  | 'apply_change'
  | 'save_note'
  | 'open_view'
  | 'run_command'
  | 'retry'
  | 'cancel';

export interface ProposedAction {
  id: string;
  kind: ProposedActionKind;
  label: string;
  description?: string;
  command?: string[];
  payload?: Record<string, unknown>;
  requiresConfirmation?: boolean;
  status?: 'pending' | 'running' | 'executed' | 'dismissed' | 'failed';
  resultNote?: string;
}

export type HarnessStage =
  | 'queued'
  | 'reasoning'
  | 'proposing_actions'
  | 'done'
  | 'error'
  | 'cancelled';

export interface HarnessStageEvent {
  stage: HarnessStage;
  label: string;
  timestamp: string;
  detail?: string;
}

export interface HarnessJobState {
  jobId: string;
  prompt: string;
  stage: HarnessStage;
  events: HarnessStageEvent[];
  summary: string;
  rationale: string[];
  rawTrace?: string;
  actions: ProposedAction[];
  endpoint: string;
  mode: 'external-harness' | 'local-adapter';
  elapsedMs: number;
  artifactView?: ViewSpec;
  error?: string;
}

export type AdaptiveViewKind =
  | 'search_results'
  | 'document_reader'
  | 'run_monitor'
  | 'code_review'
  | 'note_or_translate'
  | 'action_card'
  | 'cli_blocks'
  | 'external_module';

export interface SearchResultsData {
  query: string;
  hits: SearchHit[];
  totalDocs: number;
  totalPages: number;
  answerSummary?: {
    title: string;
    bullets: Array<{ term: string; detail: string }>;
    verification?: VerificationResult;
    primaryCitation?: Citation;
  };
}

export interface DocumentReaderData {
  docId: string;
  docName: string;
  pageNumber: number;
  highlightTerms?: string[];
  citationReason?: string;
}

export interface RunMonitorData {
  active: RunInfo | null;
  runs: Array<{
    name: string;
    done: boolean;
    last_step: string | null;
    steps: number;
  }>;
  refusal?: {
    exitCode: RatExitCode;
    command: string;
    reason: string;
  };
  lastSignal?: {
    action: 'pause' | 'resume';
    signal: 'SIGSTOP' | 'SIGCONT';
    pids: number[];
    note: string;
  };
}

export interface CodeReviewData {
  target: string;
  summary: string;
  lenses: ReviewLens[];
  findings: ReviewFinding[];
  proposedActions: ProposedAction[];
}

export interface NoteOrTranslateData {
  mode: 'notes' | 'translate';
  notes?: SmartNote[];
  draftNote?: {
    title: string;
    body: string;
    sourceDocId?: string;
    sourceDocName?: string;
    sourcePage?: number;
    tags?: string[];
  };
  translation?: TranslationPayload;
}

export interface CliBlocksData {
  envelope: RatCliEnvelope;
}

export interface ExternalModuleData {
  moduleId: string;
  query?: string;
  params?: Record<string, unknown>;
}

export interface ViewSpecMeta {
  command?: string;
  argv?: string[];
  exitCode?: RatExitCode;
  latencyMs?: number;
  transport?: RatTransportSource;
  refused?: boolean;
  refusalReason?: string;
  schema?: 'rat.cli/1';
}

export interface ViewSpec<TData = unknown> {
  id: string;
  schemaVersion: 1;
  kind: AdaptiveViewKind;
  title: string;
  subtitle?: string;
  mountSlot?: 'inline' | 'workbench' | 'drawer';
  moduleId?: string;
  data: TData;
  meta?: ViewSpecMeta;
}
