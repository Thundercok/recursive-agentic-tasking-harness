export type Mood = 'linen' | 'lantern';

export type DeskVisibility = 'full' | 'whisper' | 'pocket';

export type WorkspaceTab = 'desk' | 'translate' | 'quiz' | 'notes';

export type StepPhase = '' | 'working' | 'done' | 'missed';

export interface StepState {
  find: StepPhase;
  check: StepPhase;
  quote: StepPhase;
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
  pages: DocumentPage[];
  isSeeded?: boolean;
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

export interface AnswerBullet {
  term: string;
  detail: string;
}

export interface CitationSource {
  docId: string;
  docName: string;
  pageNumber: number;
  section: string;
  excerpt: string;
}

export interface VerificationResult {
  passed: boolean;
  matchRatio: number;
  matchedClaims: number;
  totalClaims: number;
  label: string;
}

export interface ViewSpecAction {
  label: string;
  command: string;
}

export interface ViewSpec {
  command: string;
  title: string;
  summary: string;
  columns: string[];
  rows: string[][];
  actions?: ViewSpecAction[];
}

export type DeskViewKind = 'answer' | 'search' | 'missed' | 'command' | 'chat' | 'error';

export interface AgentToolStep {
  id: string;
  tool: string;
  label: string;
  status: 'running' | 'done' | 'missed';
}

export interface SuggestedModuleAction {
  label: string;
  kind: 'upload' | 'tab' | 'query' | 'library';
  tab?: WorkspaceTab;
  query?: string;
}

export interface DeskResult {
  id: string;
  kind: DeskViewKind;
  query: string;
  fileName: string;
  docId?: string;
  pageNumber?: number;
  title?: string;
  bullets?: AnswerBullet[];
  summaryText?: string;
  sources?: CitationSource[];
  verification?: VerificationResult;
  searchHits?: SearchHit[];
  commandSpec?: ViewSpec;
  suggestedActions?: SuggestedModuleAction[];
  errorMessage?: string;
  createdAt: string;
}

export interface TranslationGlossaryItem {
  source: string;
  target: string;
  note?: string;
}

export interface TranslationRecord {
  id: string;
  direction: 'en-vi' | 'vi-en';
  sourceText: string;
  translatedText: string;
  glossary: TranslationGlossaryItem[];
  sourceDocName?: string;
  sourcePage?: number;
  createdAt: string;
}

export interface QuizQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  sourcePage: number;
}

export interface QuizSet {
  id: string;
  docId: string;
  docName: string;
  title: string;
  questions: QuizQuestion[];
  createdAt: string;
}

export interface SmartNote {
  id: string;
  title: string;
  content: string;
  sourceDocName?: string;
  sourcePage?: number;
  tags: string[];
  updatedAt: string;
}

export interface PageReaderState {
  docId: string;
  pageNumber: number;
  highlightTerms: string[];
}

export type RouteKind = 'chat' | 'translate' | 'notes' | 'quiz' | 'tools' | 'library' | 'search';

export interface ActiveRoute {
  kind: RouteKind;
  tab: WorkspaceTab;
  toolTag: string;
  label: string;
  rawInput: string;
  payload: string;
  direction?: 'en-vi' | 'vi-en';
}

export type RoutedIntent =
  | { type: 'command'; command: string }
  | { type: 'translate'; text: string; direction: 'en-vi' | 'vi-en' }
  | { type: 'quiz'; topic: string }
  | { type: 'note'; action: 'open' | 'create'; content: string }
  | { type: 'library' }
  | { type: 'search'; query: string }
  | { type: 'ask'; query: string };
