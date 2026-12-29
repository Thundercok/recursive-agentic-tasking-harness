import type { CapabilityNode } from './capabilityGraph';
import { WHOLE_PROJECT, assignWorkNodesToDomains } from './unifiedGraph';
import type { WorkNode } from './workGraph';
import type { CliMode } from './workGraphCli';

/**
 * The areas somebody has worked in. The map used to draw every part of the code and what imports what, so a project
 * without a single task was already full of shapes and arrows that said nothing about the work.
 */
export function areasWithWork(
  areas: readonly CapabilityNode[],
  steps: readonly WorkNode[],
  pastChats: readonly WorkNode[]
): CapabilityNode[] {
  const used = new Set(Object.values(assignWorkNodesToDomains([...steps, ...pastChats], areas, false)));
  const drawn = areas.filter((a) => used.has(a.id));
  // Once areas are drawn, a step that is in none of them needs a place too, and a guessed area would be a false one
  const homeless = Object.keys(assignWorkNodesToDomains(steps, drawn, false)).length < steps.length;
  if (homeless && (drawn.length > 0 || pastChats.length > 0)) {
    drawn.push({ id: WHOLE_PROJECT, label: 'Whole project', files: [], fileCount: 0, commits: [], chats: [] });
  }
  return drawn;
}

export interface FirstTask {
  id: string;
  label: string;
  /** What it may do to the files. */
  note: string;
  prompt: string;
  mode: CliMode;
}

/** Offered while a project has no steps. A click only fills the message box. */
export const FIRST_TASKS: readonly FirstTask[] = [
  {
    id: 'explain',
    label: 'Explain this project to me',
    note: 'only reads',
    prompt: 'Explain this project to someone who has never seen it: what it does, how to run it, and where the main parts are.',
    mode: 'ask',
  },
  {
    id: 'tests',
    label: 'Run the tests and fix what fails',
    note: 'can edit files',
    prompt: 'Run this project’s tests. If something fails, find out why and fix it. If everything passes, say so and change nothing.',
    mode: 'build',
  },
  {
    id: 'bug',
    label: 'Find one real bug and fix it',
    note: 'can edit files',
    prompt: 'Find one real bug in this project, show how to make it happen, and fix it with a test. Fix only that one.',
    mode: 'build',
  },
];
