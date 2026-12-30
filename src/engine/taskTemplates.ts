import type { RatCoreSessionMode } from '../hooks/turnExecutionHelpers';
import type { WorkspaceConversation } from './workspaceStore';
import { resolveAssistantMessageStatus, resolveCoreRunWinner } from './runsModel';

export interface QuickTaskTemplate {
  id: string;
  label: string;
  subtitle: string;
  mode: RatCoreSessionMode;
  prompt: string;
  custom?: boolean;
}

const CUSTOM_TEMPLATES_STORAGE_KEY = 'rat-desk-custom-templates-v1';
const VALID_MODES = new Set<RatCoreSessionMode>(['build', 'plan', 'architect', 'ask']);
const MAX_CUSTOM_TEMPLATES = 24;

export const DEFAULT_TASK_TEMPLATES: QuickTaskTemplate[] = [
  {
    id: 'run-tests',
    label: 'Run tests & summarize',
    subtitle: 'Check suite status and report failures',
    mode: 'ask',
    prompt: 'Run the test suite, report any failing checks, and summarize the root cause.',
  },
  {
    id: 'explain-failure',
    label: 'Explain last failure',
    subtitle: 'Inspect logs without editing files',
    mode: 'ask',
    prompt: 'Inspect the latest failing test or error log and explain what broke and why.',
  },
  {
    id: 'review-diff',
    label: 'Review uncommitted diff',
    subtitle: 'Scan current changes for regressions',
    mode: 'ask',
    prompt: 'Review the current uncommitted git diff for bugs, edge cases, or missing tests.',
  },
  {
    id: 'fix-checks',
    label: 'Fix failing checks',
    subtitle: 'Apply minimal fix and verify tests pass',
    mode: 'build',
    prompt: 'Identify and fix the currently failing checks with minimal changes, then re-run tests.',
  },
  {
    id: 'project-health',
    label: 'Check project health',
    subtitle: 'Verify build, lint, and workspace state',
    mode: 'ask',
    prompt: 'Check build status, linter output, and git status, then give a concise summary.',
  },
];

export function readCustomTaskTemplates(
  storage: Pick<Storage, 'getItem'> | null | undefined
): QuickTaskTemplate[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(CUSTOM_TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: QuickTaskTemplate[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      const label = typeof item.label === 'string' ? item.label.trim() : '';
      const prompt = typeof item.prompt === 'string' ? item.prompt.trim() : '';
      const subtitle = typeof item.subtitle === 'string' ? item.subtitle.trim() : '';
      const mode: RatCoreSessionMode = VALID_MODES.has(item.mode) ? item.mode : 'ask';
      if (!id || !label || !prompt) continue;
      out.push({
        id,
        label: label.slice(0, 60),
        subtitle: subtitle.slice(0, 90) || (mode === 'build' ? 'Custom build task' : `Custom ${mode} task`),
        mode,
        prompt: prompt.slice(0, 1200),
        custom: true,
      });
      if (out.length >= MAX_CUSTOM_TEMPLATES) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function writeCustomTaskTemplates(
  templates: QuickTaskTemplate[],
  storage: Pick<Storage, 'setItem'> | null | undefined
): void {
  if (!storage) return;
  try {
    const customOnly = templates
      .filter((t) => t.custom)
      .slice(0, MAX_CUSTOM_TEMPLATES)
      .map(({ id, label, subtitle, mode, prompt }) => ({
        id,
        label,
        subtitle,
        mode,
        prompt,
        custom: true,
      }));
    storage.setItem(CUSTOM_TEMPLATES_STORAGE_KEY, JSON.stringify(customOnly));
  } catch {
    // ignore storage quota errors
  }
}

export function mergeTaskTemplates(custom: QuickTaskTemplate[]): QuickTaskTemplate[] {
  return [...custom.map((t) => ({ ...t, custom: true })), ...DEFAULT_TASK_TEMPLATES];
}

export function createCustomTaskTemplate(input: {
  label: string;
  subtitle?: string;
  mode: RatCoreSessionMode;
  prompt: string;
}): QuickTaskTemplate | null {
  const label = input.label.trim().slice(0, 60);
  const prompt = input.prompt.trim().slice(0, 1200);
  if (!label || !prompt) return null;
  const mode: RatCoreSessionMode = VALID_MODES.has(input.mode) ? input.mode : 'ask';
  const subtitle =
    input.subtitle?.trim().slice(0, 90) ||
    (mode === 'build' ? 'Custom build task' : `Custom ${mode} task`);
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const suffix = Math.random().toString(36).slice(2, 7);
  return {
    id: `custom-${slug || 'task'}-${suffix}`,
    label,
    subtitle,
    mode,
    prompt,
    custom: true,
  };
}

export interface ContextualFollowUp {
  id: string;
  label: string;
  mode: RatCoreSessionMode;
  prompt: string;
}

/**
 * Generates contextual one-tap follow-up actions for supervising a chat run
 * without typing on a tablet keyboard.
 */
export function buildContextualFollowUps(
  conversation: WorkspaceConversation | null | undefined
): ContextualFollowUp[] {
  if (!conversation || conversation.messages.length === 0) {
    return [
      {
        id: 'followup-run-tests',
        label: 'Run tests',
        mode: 'ask',
        prompt: 'Run the relevant test suite and summarize the result.',
      },
      {
        id: 'followup-check-health',
        label: 'Check health',
        mode: 'ask',
        prompt: 'Check build, lint, and git status and report any issues.',
      },
    ];
  }

  const lastAssistant = [...conversation.messages]
    .reverse()
    .find((m) => m.role === 'assistant');

  const status = lastAssistant ? resolveAssistantMessageStatus(lastAssistant) : 'done';
  const winner = lastAssistant ? resolveCoreRunWinner(lastAssistant) : null;
  const hasDiff = Boolean(winner?.diff?.trim());

  if (status === 'failed') {
    return [
      {
        id: 'followup-fix-error',
        label: 'Fix & re-run check',
        mode: 'build',
        prompt: 'Fix the failure from the previous step with minimal changes and re-run the failing check.',
      },
      {
        id: 'followup-explain-error',
        label: 'Explain why it failed',
        mode: 'ask',
        prompt: 'Explain the root cause of the previous failure concisely without editing files.',
      },
      {
        id: 'followup-run-tests',
        label: 'Re-run tests',
        mode: 'ask',
        prompt: 'Re-run the test suite and report which tests pass or fail.',
      },
    ];
  }

  if (hasDiff) {
    return [
      {
        id: 'followup-run-tests',
        label: 'Run tests',
        mode: 'ask',
        prompt: 'Run the relevant test suite to verify the changes from the last turn.',
      },
      {
        id: 'followup-review-diff',
        label: 'Review edge cases',
        mode: 'ask',
        prompt: 'Review the diff we just applied for edge cases, regressions, or missing tests.',
      },
      {
        id: 'followup-tighten',
        label: 'Add missing test',
        mode: 'build',
        prompt: 'Add a focused regression test for the change we just made and verify it passes.',
      },
    ];
  }

  return [
    {
      id: 'followup-apply-fix',
      label: 'Apply minimal fix',
      mode: 'build',
      prompt: 'Apply the minimal fix based on your analysis above and verify the check passes.',
    },
    {
      id: 'followup-run-tests',
      label: 'Run tests',
      mode: 'ask',
      prompt: 'Run the test suite and summarize the current status.',
    },
    {
      id: 'followup-next-steps',
      label: 'Propose next step',
      mode: 'plan',
      prompt: 'Propose the single highest-value next step in 3 bullet points without editing files.',
    },
  ];
}
