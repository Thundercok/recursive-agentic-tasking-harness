import { useCallback, useEffect, useState } from 'react';
import type { RunInfo, SmartNote, ViewSpec, WorkspaceDocument } from '../types/viewSpec';

const NOTES_STORAGE_KEY = 'rat_workspace_notes_v2';
const THEME_STORAGE_KEY = 'rat_theme_v2';

export interface BridgeHealth {
  checked: boolean;
  hasPythonBridge: boolean;
  pythonRunner: string | null;
  hasGeminiKey: boolean;
  hasExternalHarness: boolean;
}

export const DEFAULT_WORKSPACE_DOCUMENTS: WorkspaceDocument[] = [
  {
    id: 'doc-rat-contract',
    name: 'RAT-Architecture-Contract.md',
    kind: 'md',
    sizeBytes: 6420,
    addedAt: '2026-12-02',
    category: 'Architecture',
    path: 'docs/RAT-Architecture-Contract.md',
    pages: [
      {
        pageNumber: 1,
        heading: 'Deterministic Local Engine & rat.cli/1',
        text: 'RAT (deterministic-local-assistant) runs fast local indexing with SQLite FTS5, semantic vectors, and Reciprocal Rank Fusion (RRF k=60). Every structured CLI view command returns a rat.cli/1 JSON envelope containing schema, command, argv, ok, exit_code, data, and view. Exit codes are strictly typed: 0 ok, 1 failed, 2 invalid usage, and 3 refused on purpose (for example, a locked blind label desk or mismatched MLX run name).',
      },
      {
        pageNumber: 2,
        heading: 'Two-Repo Boundary: Local RAT vs External Harness',
        text: 'RAT owns local deterministic execution, hybrid search, file/PDF citation reading, MLX process signaling (SIGSTOP/SIGCONT), and the TypeScript adaptive UI host. Heavy multi-step reasoning is escalated to an external harness repository over POST /api/harness/run. The harness streams lifecycle states (queued, reasoning, proposing_actions, done) and returns concise outcomes with concrete ProposedAction payloads rather than raw log dumps.',
      },
      {
        pageNumber: 3,
        heading: 'Adaptive ViewSpec & External Module Contract',
        text: 'External apps and developer tools integrate through registerModule() with an id, title, triggers, mountSlot (inline, workbench, or drawer), render(props), and emitAction(). Modules inherit shared Swiss/TUI design tokens and surface hierarchy so every mounted view behaves as part of one cohesive desktop application.',
      },
    ],
  },
  {
    id: 'doc-mlx-runbook',
    name: 'MLX-Eval-Runbook.md',
    kind: 'md',
    sizeBytes: 4180,
    addedAt: '2026-12-02',
    category: 'Operations',
    path: 'docs/MLX-Eval-Runbook.md',
    pages: [
      {
        pageNumber: 1,
        heading: 'Apple Silicon MLX Run Control & Safety Guards',
        text: 'Active MLX evaluation runs on Apple Silicon can be paused via rat runs pause <run> (sending SIGSTOP to release GPU and CPU immediately while preserving unified RAM state) and resumed via rat runs resume <run> (SIGCONT). If the run name is omitted or does not match the active run, RAT refuses with exit code 3 to avoid signaling the wrong training job.',
      },
      {
        pageNumber: 2,
        heading: 'Blind Intervention Labeling & Cohen Kappa',
        text: 'The blind label desk hides automated intervention outcomes while a human reviewer labels rows. Opening the label desk on a run whose automated analysis has not finished is deliberately refused with exit code 3. Once complete, rat label <run> --report computes observed agreement and Cohen kappa.',
      },
    ],
  },
];

export const INITIAL_ACTIVE_RUN: RunInfo = {
  name: 'mlx-qwen3-eval-042',
  repo: '~/research/rat-evals',
  current: 'eval_interventions',
  done: false,
  paused: false,
  elapsed_s: 1420,
  eta_s: 690,
  eta_source: 'progress',
  progress: {
    done: 312,
    total: 480,
    file: 'eval_math_interventions.jsonl',
  },
  steps: [
    { name: 'prepare_prompts', started: '09:11:04', duration_s: 84, status: 'done' },
    { name: 'baseline_decode', started: '09:12:28', duration_s: 520, status: 'done' },
    { name: 'logit_probe_capture', started: '09:21:08', duration_s: 410, status: 'done' },
    { name: 'eval_interventions', started: '09:27:58', duration_s: 406, status: 'active' },
  ],
  jobs: [
    { pid: 48210, ppid: 48192, stat: 'R+', command: 'python -m mlx_lm.evaluate --model Qwen3-8B-4bit --run mlx-qwen3-eval-042' },
    { pid: 48214, ppid: 48210, stat: 'S+', command: 'python -m rat.research.intervention_worker --shards 2' },
  ],
  log_path: 'audit/mlx-qwen3-eval-042/run.log',
  lock_state: {
    labelDeskLocked: true,
    reason: 'Automated intervention analysis is still running; blind label desk enforces exit code 3 lock.',
  },
};

const INITIAL_NOTES: SmartNote[] = [
  {
    id: 'note-boundary-1',
    title: 'Two-Repo Contract: RAT vs Heavy Harness',
    body: 'Keep local FTS5/RRF search, MLX SIGSTOP/SIGCONT controls, and rat.cli/1 commands instant inside RAT. Escalate multi-step planning over /api/harness/run into concrete ProposedAction[] items.',
    sourceDocId: 'doc-rat-contract',
    sourceDocName: 'RAT-Architecture-Contract.md',
    sourcePage: 2,
    createdAt: '2026-12-02 09:30',
    tags: ['architecture', 'harness'],
  },
];

function loadSavedNotes(): SmartNote[] {
  try {
    const raw = localStorage.getItem(NOTES_STORAGE_KEY);
    if (!raw) return INITIAL_NOTES;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : INITIAL_NOTES;
  } catch {
    return INITIAL_NOTES;
  }
}

function loadTheme(): 'dark' | 'light' {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function useWorkspaceStore() {
  const [documents, setDocuments] = useState<WorkspaceDocument[]>(DEFAULT_WORKSPACE_DOCUMENTS);
  const [notes, setNotes] = useState<SmartNote[]>(loadSavedNotes);
  const [activeRun, setActiveRun] = useState<RunInfo | null>(INITIAL_ACTIVE_RUN);
  const [workbenchSpec, setWorkbenchSpec] = useState<ViewSpec | null>(null);
  const [workbenchOpen, setWorkbenchOpen] = useState<boolean>(false);
  const [workbenchPinned, setWorkbenchPinned] = useState<boolean>(false);
  const [modulesDrawerOpen, setModulesDrawerOpen] = useState<boolean>(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(loadTheme);
  const [bridgeHealth, setBridgeHealth] = useState<BridgeHealth>({
    checked: false,
    hasPythonBridge: false,
    pythonRunner: null,
    hasGeminiKey: false,
    hasExternalHarness: false,
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage quota
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(notes));
    } catch {
      // ignore storage quota
    }
  }, [notes]);

  useEffect(() => {
    let active = true;
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setBridgeHealth({
          checked: true,
          hasPythonBridge: Boolean(data.hasPythonBridge),
          pythonRunner: data.pythonRunner ?? null,
          hasGeminiKey: Boolean(data.hasGeminiKey),
          hasExternalHarness: Boolean(data.hasExternalHarness),
        });
      })
      .catch(() => {
        if (!active) return;
        setBridgeHealth((prev) => ({ ...prev, checked: true }));
      });
    return () => {
      active = false;
    };
  }, []);

  const addDocument = useCallback((doc: WorkspaceDocument) => {
    setDocuments((prev) => [doc, ...prev.filter((d) => d.id !== doc.id)]);
  }, []);

  const removeDocument = useCallback((docId: string) => {
    setDocuments((prev) => prev.filter((d) => d.id !== docId));
  }, []);

  const addNote = useCallback((input: Omit<SmartNote, 'id' | 'createdAt'>): SmartNote => {
    const now = new Date();
    const created: SmartNote = {
      ...input,
      id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      createdAt: `${now.toISOString().slice(0, 10)} ${now.toTimeString().slice(0, 5)}`,
    };
    setNotes((prev) => [created, ...prev]);
    return created;
  }, []);

  const deleteNote = useCallback((id: string) => {
    setNotes((prev) => prev.filter((n) => n.id !== id));
  }, []);

  const openInWorkbench = useCallback((spec: ViewSpec) => {
    setWorkbenchSpec(spec);
    setWorkbenchOpen(true);
  }, []);

  const closeWorkbench = useCallback(() => {
    setWorkbenchOpen(false);
    setWorkbenchPinned(false);
  }, []);

  const toggleWorkbenchPin = useCallback(() => {
    setWorkbenchPinned((prev) => !prev);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  return {
    documents,
    addDocument,
    removeDocument,
    notes,
    addNote,
    deleteNote,
    activeRun,
    setActiveRun,
    workbenchSpec,
    setWorkbenchSpec,
    workbenchOpen,
    workbenchPinned,
    openInWorkbench,
    closeWorkbench,
    toggleWorkbenchPin,
    modulesDrawerOpen,
    setModulesDrawerOpen,
    theme,
    toggleTheme,
    bridgeHealth,
  };
}
