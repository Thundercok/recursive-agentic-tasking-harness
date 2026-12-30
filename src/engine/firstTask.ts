import type { CliMode } from './workGraphCli';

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
