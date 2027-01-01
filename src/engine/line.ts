export type Step = 'do' | 'rules' | 'check' | 'prove' | 'you';

export interface LineCounts {
  turns: number;
  limit: number;
  stopped: number;
  toRules: number;
  toCheck: number;
  red: number;
  toProve: number;
  noProof: number;
  proven: number;
}

export interface LineJob {
  id: string;
  project: string;
  title: string;
  agent: string;
  step: Step;
  state: 'running' | 'queued' | 'needs_you' | 'finished';
  note: string;
  question?: string;
  summary: string;
  minutes: number;
  /** Optional worktree / sibling file overlap note inside the same repo (plain words). */
  relation?: string;
  /** True when the session comes from the archived/shelved slice (?archived=1). */
  archived?: boolean;
  /** The app the chat was held in, when that was not RAT. */
  source?: 'claude' | 'antigravity';
  /** The files such a chat wrote, named from the repo's top. */
  files?: string[];
  /** The chat that opened this one for a part of its job. */
  openedBy?: string;
  /** The named agent this chat is: its id, the name the user sees, and coordinator or worker. */
  agentId?: string;
  agentName?: string;
  agentRole?: 'coordinator' | 'worker' | 'teammate';
  /** What the agent is doing now, e.g. "handling the UI". */
  agentActivity?: string;
  /** The archive key of the chat's log ("rat_state:sessions/…/<chat>.jsonl", "claude:<folder>/<session>.jsonl",
   *  "antigravity:<conversation>/…"): Delete moves that file (an Antigravity conversation's folder) to the Trash. */
  transcriptKey?: string;
  /** More transcripts of the same chat (a Claude Code chat that moved to a worktree has one in each folder). */
  transcriptAlsoKeys?: string[];
}

export interface LineProject {
  project: string;
  counts: LineCounts;
  jobs: LineJob[];
  /** The project's own chat, which the jobs are inside of. `empty` until something was said in it. */
  home?: LineJob & { empty?: boolean };
  /** False for a folder RAT only found: the user has not picked it, nor worked in it. */
  chosen?: boolean;
  path?: string;
  /** When somebody last committed there, in seconds. */
  touched?: number;
}

export interface LineData {
  available: boolean;
  reason?: string;
  projects: LineProject[];
}

/** RAT knows this chat: one of a project's chats, or the project's own. */
export function hasChat(line: LineData, chatId: string): boolean {
  return line.projects.some((p) => p.home?.id === chatId || p.jobs.some((j) => j.id === chatId));
}

export type LineScope =
  | { kind: 'everything' }
  | { kind: 'waiting' }
  | { kind: 'repo'; project: string };

export interface RepoJobGroup {
  project: string;
  jobs: LineJob[];
  waitingCount: number;
  activeCount: number;
  finishedCount: number;
  /** True when the repo has at least one job and every job in it is finished. */
  allFinished: boolean;
  /** Short quiet summary for collapsed finished repos, e.g. "1 proven". */
  finishedSummary: string;
}

export interface RepoRailItem {
  project: string;
  waitingCount: number;
  activeCount: number;
  finishedCount: number;
  allFinished: boolean;
}

export interface StepExplanation {
  step: Step;
  name: string;
  headline: string;
  caption: string;
  tone: 'neutral' | 'warning' | 'danger';
}

export interface StepSignal {
  step: Step;
  name: string;
  metric: string;
  tone: 'neutral' | 'warning' | 'danger' | 'accent';
  /** 0..1 intensity for the thin 3px proportional ledger bar */
  intensity: number;
  activeCount: number;
  needsYouCount: number;
}

export const STEPS: readonly Step[] = ['do', 'rules', 'check', 'prove', 'you'] as const;

export const STEP_NAMES: Record<Step, string> = {
  do: 'Do',
  rules: 'Rules',
  check: 'Check',
  prove: 'Prove',
  you: 'You',
};

export const STEP_CAPTIONS: Record<Step, string> = {
  do: 'A model does the work.',
  rules: 'Saved rules, checked by code. No model, no tokens.',
  check: 'Project tests, run by code.',
  prove: 'A test must fail without the change.',
  you: 'The line stops here until you answer.',
};

export const MAX_FINISHED_AT_YOU = 3;

export function emptyCounts(): LineCounts {
  return {
    turns: 0,
    limit: 0,
    stopped: 0,
    toRules: 0,
    toCheck: 0,
    red: 0,
    toProve: 0,
    noProof: 0,
    proven: 0,
  };
}

function safeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

export function normalizeCounts(counts?: Partial<LineCounts> | null): LineCounts {
  if (!counts) return emptyCounts();
  return {
    turns: safeInt(counts.turns),
    limit: safeInt(counts.limit),
    stopped: safeInt(counts.stopped),
    toRules: safeInt(counts.toRules),
    toCheck: safeInt(counts.toCheck),
    red: safeInt(counts.red),
    toProve: safeInt(counts.toProve),
    noProof: safeInt(counts.noProof),
    proven: safeInt(counts.proven),
  };
}

/**
 * Sums LineCounts across a list of projects (used for "Everything" and "Waiting on you").
 */
export function sumCounts(projects: readonly LineProject[]): LineCounts {
  const total = emptyCounts();
  for (const item of projects) {
    const c = normalizeCounts(item.counts);
    total.turns += c.turns;
    total.limit += c.limit;
    total.stopped += c.stopped;
    total.toRules += c.toRules;
    total.toCheck += c.toCheck;
    total.red += c.red;
    total.toProve += c.toProve;
    total.noProof += c.noProof;
    total.proven += c.proven;
  }
  return total;
}

/**
 * Returns projects filtered to a single repo name, or all projects when `selectedProject` is empty/null.
 */
export function filterProjects(
  projects: readonly LineProject[],
  selectedProject: string | null
): LineProject[] {
  if (!selectedProject) return [...projects];
  return projects.filter((p) => p.project === selectedProject);
}

const STEP_LIST_ORDER: Record<Step, number> = {
  you: 0,
  prove: 1,
  check: 2,
  rules: 3,
  do: 4,
};

const STATE_PRIORITY: Record<LineJob['state'], number> = {
  needs_you: 0,
  running: 1,
  queued: 2,
  finished: 3,
};

function jobMinutes(job: LineJob): number {
  return typeof job.minutes === 'number' && Number.isFinite(job.minutes) ? Math.max(0, job.minutes) : 0;
}

/**
 * Extracts the blocking task title from a queued job's note ("waits for <title>").
 */
export function extractWaitsFor(job: LineJob): string | null {
  if (job.state !== 'queued') return null;
  const note = (job.note || '').trim();
  const match = /^waits\s+for\s+(.+)$/i.exec(note);
  return match ? match[1].trim() : null;
}

/**
 * Orders jobs for display:
 * - At You: jobs needing an answer come first (longest waiting first), followed by at most 3 finished ones (newest first).
 * - Across all steps: You first (waiting), then active work moving along the line, then finished.
 */
export function orderJobs(
  jobs: readonly LineJob[],
  maxFinishedAtYou: number = MAX_FINISHED_AT_YOU
): LineJob[] {
  const youNeeds: LineJob[] = [];
  const youFinished: LineJob[] = [];
  const otherJobs: LineJob[] = [];

  for (const job of jobs) {
    if (job.step === 'you') {
      if (job.state === 'needs_you') {
        youNeeds.push(job);
      } else {
        youFinished.push(job);
      }
    } else {
      otherJobs.push(job);
    }
  }

  // Longest waiting needs_you first
  youNeeds.sort((a, b) => jobMinutes(b) - jobMinutes(a) || a.title.localeCompare(b.title));
  // Most recently finished first, capped to maxFinishedAtYou
  youFinished.sort((a, b) => jobMinutes(a) - jobMinutes(b) || a.title.localeCompare(b.title));
  const cappedFinished = youFinished.slice(0, Math.max(0, maxFinishedAtYou));

  // Non-You jobs: Prove -> Check -> Rules -> Do; running before queued; newest first
  otherJobs.sort((a, b) => {
    const stepDiff = STEP_LIST_ORDER[a.step] - STEP_LIST_ORDER[b.step];
    if (stepDiff !== 0) return stepDiff;
    const stateDiff = STATE_PRIORITY[a.state] - STATE_PRIORITY[b.state];
    if (stateDiff !== 0) return stateDiff;
    const minDiff = jobMinutes(a) - jobMinutes(b);
    if (minDiff !== 0) return minDiff;
    return a.title.localeCompare(b.title);
  });

  // Inside a repo or list, keep queued jobs directly beneath the running job they wait for when possible
  const orderedActive: LineJob[] = [];
  const queuedJobs = otherJobs.filter((j) => j.state === 'queued');
  const placedQueued = new Set<string>();
  for (const job of otherJobs) {
    if (job.state === 'queued') continue;
    orderedActive.push(job);
    for (const q of queuedJobs) {
      if (placedQueued.has(q.id)) continue;
      const waitsFor = extractWaitsFor(q);
      if (waitsFor && waitsFor.toLowerCase() === job.title.toLowerCase()) {
        orderedActive.push(q);
        placedQueued.add(q.id);
      }
    }
  }
  for (const q of queuedJobs) {
    if (!placedQueued.has(q.id)) {
      orderedActive.push(q);
    }
  }

  return [...youNeeds, ...orderedActive, ...cappedFinished];
}

/**
 * Collects, filters, and orders all jobs across a project scope.
 */
export function selectScopedView(
  projects: readonly LineProject[],
  selectedProject: string | null
): {
  counts: LineCounts;
  jobs: LineJob[];
  jobsByStep: Record<Step, LineJob[]>;
} {
  const scoped = filterProjects(projects, selectedProject);
  const counts = sumCounts(scoped);
  const allJobs: LineJob[] = [];
  for (const p of scoped) {
    for (const j of p.jobs ?? []) {
      allJobs.push(j);
    }
  }
  const ordered = orderJobs(allJobs);
  const jobsByStep: Record<Step, LineJob[]> = {
    do: [],
    rules: [],
    check: [],
    prove: [],
    you: [],
  };
  for (const job of ordered) {
    jobsByStep[job.step].push(job);
  }
  return { counts, jobs: ordered, jobsByStep };
}

function summarizeFinishedJobs(jobs: readonly LineJob[]): string {
  const proven = jobs.filter((j) => j.note.toLowerCase().includes('proven')).length;
  const failed = jobs.filter((j) => j.note.toLowerCase().includes('failed')).length;
  const parts: string[] = [];
  if (proven > 0) parts.push(`${proven} proven`);
  if (failed > 0) parts.push(`${failed} failed`);
  const rest = jobs.length - proven - failed;
  if (rest > 0) parts.push(`${rest} done`);
  return parts.length > 0 ? parts.join(' · ') : `${jobs.length} finished`;
}

/**
 * Groups jobs by repository for the editorial sheet, separating active repos from
 * all-finished repos (which collapse cleanly at the bottom unless explicitly opened).
 */
export function groupJobsByRepo(
  projects: readonly LineProject[],
  scope: LineScope
): {
  activeGroups: RepoJobGroup[];
  quietGroups: RepoJobGroup[];
  allVisibleJobs: LineJob[];
} {
  const scopedProjects =
    scope.kind === 'repo' ? filterProjects(projects, scope.project) : [...projects];

  const groups: RepoJobGroup[] = [];
  for (const proj of scopedProjects) {
    const rawJobs = proj.jobs ?? [];
    const filtered =
      scope.kind === 'waiting'
        ? rawJobs.filter((j) => j.state === 'needs_you')
        : rawJobs;
    if (filtered.length === 0) continue;

    const ordered = orderJobs(filtered);
    const waitingCount = ordered.filter((j) => j.state === 'needs_you').length;
    const activeCount = ordered.filter((j) => j.state === 'running' || j.state === 'queued').length;
    const finishedCount = ordered.filter((j) => j.state === 'finished').length;
    const allFinished = ordered.length > 0 && waitingCount === 0 && activeCount === 0;

    groups.push({
      project: proj.project,
      jobs: ordered,
      waitingCount,
      activeCount,
      finishedCount,
      allFinished,
      finishedSummary: allFinished ? summarizeFinishedJobs(ordered) : '',
    });
  }

  // Repos needing attention first (longest-waiting job first), then repos with most parallel work
  const maxWait = (g: RepoJobGroup) =>
    g.jobs.reduce((max, j) => (j.state === 'needs_you' ? Math.max(max, jobMinutes(j)) : max), -1);

  const activeGroups = groups
    .filter((g) => !g.allFinished || scope.kind === 'repo')
    .sort((a, b) => {
      if (a.waitingCount > 0 !== b.waitingCount > 0) return a.waitingCount > 0 ? -1 : 1;
      if (a.waitingCount > 0 && b.waitingCount > 0) {
        const waitDiff = maxWait(b) - maxWait(a);
        if (waitDiff !== 0) return waitDiff;
      }
      if (b.waitingCount !== a.waitingCount) return b.waitingCount - a.waitingCount;
      if (b.activeCount !== a.activeCount) return b.activeCount - a.activeCount;
      return 0;
    });

  const quietGroups = scope.kind === 'repo' ? [] : groups.filter((g) => g.allFinished);
  const allVisibleJobs = [
    ...activeGroups.flatMap((g) => g.jobs),
    ...quietGroups.flatMap((g) => g.jobs),
  ];

  return { activeGroups, quietGroups, allVisibleJobs };
}

/**
 * Builds the quiet per-repository summary items rendered in the single 208px left rail.
 */
export function buildRepoRailItems(projects: readonly LineProject[]): RepoRailItem[] {
  return projects.map((p) => {
    const jobs = p.jobs ?? [];
    const waitingCount = jobs.filter((j) => j.state === 'needs_you').length;
    const activeCount = jobs.filter((j) => j.state === 'running' || j.state === 'queued').length;
    const finishedCount = jobs.filter((j) => j.state === 'finished').length;
    const allFinished = jobs.length > 0 && waitingCount === 0 && activeCount === 0;
    return {
      project: p.project,
      waitingCount,
      activeCount,
      finishedCount,
      allFinished,
    };
  });
}

/**
 * Live job counts per station (strictly live work right now, never mixed with historical turn counts).
 */
export function countLiveByStep(jobs: readonly LineJob[]): Record<Step, { live: number; needsYou: number; total: number }> {
  const out: Record<Step, { live: number; needsYou: number; total: number }> = {
    do: { live: 0, needsYou: 0, total: 0 },
    rules: { live: 0, needsYou: 0, total: 0 },
    check: { live: 0, needsYou: 0, total: 0 },
    prove: { live: 0, needsYou: 0, total: 0 },
    you: { live: 0, needsYou: 0, total: 0 },
  };
  for (const job of jobs) {
    const bucket = out[job.step];
    bucket.total += 1;
    if (job.state === 'needs_you') {
      bucket.needsYou += 1;
      bucket.live += 1;
    } else if (job.state === 'running' || job.state === 'queued') {
      bucket.live += 1;
    }
  }
  return out;
}

/**
 * Builds the quiet masthead subtitle summarizing the active scope.
 */
export function summarizeScopeSubtitle(
  projects: readonly LineProject[],
  scope: LineScope
): string {
  const scoped = scope.kind === 'repo' ? filterProjects(projects, scope.project) : projects;
  const allJobs = scoped.flatMap((p) => p.jobs ?? []);
  const waiting = allJobs.filter((j) => j.state === 'needs_you').length;
  const running = allJobs.filter((j) => j.state === 'running').length;
  const queued = allJobs.filter((j) => j.state === 'queued').length;
  const finished = allJobs.filter((j) => j.state === 'finished').length;
  const activeRepoCount = scoped.filter((p) =>
    (p.jobs ?? []).some((j) => j.state !== 'finished')
  ).length;

  if (scope.kind === 'waiting') {
    if (waiting === 0) return 'Nothing waiting for your answer right now.';
    const waitingRepos = scoped.filter((p) =>
      (p.jobs ?? []).some((j) => j.state === 'needs_you')
    ).length;
    return `${waiting} ${waiting === 1 ? 'job needs' : 'jobs need'} your answer across ${waitingRepos} ${
      waitingRepos === 1 ? 'repository' : 'repositories'
    }`;
  }

  const parts: string[] = [];
  if (waiting > 0) parts.push(`${waiting} waiting on you`);
  if (running > 0) parts.push(`${running} running`);
  if (queued > 0) parts.push(`${queued} queued`);

  if (parts.length === 0) {
    if (finished > 0) {
      return `${finished} recent ${finished === 1 ? 'job' : 'jobs'} finished`;
    }
    return scope.kind === 'repo'
      ? `No active jobs in ${scope.project} right now`
      : 'No active jobs right now';
  }

  const joined = parts.join(' · ');
  if (scope.kind === 'everything' && activeRepoCount > 1) {
    return `${joined} across ${activeRepoCount} repositories`;
  }
  return joined;
}

/**
 * Picks the initial selected job on open: the job that has waited longest for the person
 * (`state === 'needs_you'` with largest `minutes`). Returns null if nothing waits for the person.
 */
export function pickInitialJobId(jobs: readonly LineJob[]): string | null {
  let chosen: LineJob | null = null;
  for (const job of jobs) {
    if (job.state !== 'needs_you') continue;
    if (!chosen || jobMinutes(job) > jobMinutes(chosen)) {
      chosen = job;
    }
  }
  return chosen ? chosen.id : null;
}

export function isLimitHot(counts: LineCounts): boolean {
  return counts.turns > 0 && counts.limit / counts.turns >= 0.4;
}

export function isNoProofHot(counts: LineCounts): boolean {
  const green = counts.noProof + counts.proven;
  return counts.turns > 0 && green > 0 && counts.noProof > counts.proven;
}

/**
 * Returns one plain-English diagnosis sentence summarizing historical turns across the harness
 * (or focused on one step when the user clicks a specific station word).
 */
export function buildHarnessDiagnosis(
  counts: LineCounts,
  jobsByStep: Record<Step, LineJob[]>,
  focusedStep?: Step | null
): string {
  if (focusedStep) {
    return describeStep(focusedStep, counts, jobsByStep[focusedStep] ?? []).headline;
  }
  const T = counts.turns;
  if (T === 0) {
    return 'No turns recorded yet in this scope.';
  }
  const clauses: string[] = [];
  if (counts.limit > 0) {
    clauses.push(
      counts.stopped > 0
        ? `${counts.limit} of ${T} turns hit the token limit at Do, and ${counts.stopped} stopped`
        : `${counts.limit} of ${T} turns hit the token limit at Do`
    );
  }
  if (counts.noProof > 0) {
    clauses.push(`${counts.noProof} passed without proof`);
  } else if (counts.proven > 0) {
    clauses.push(`${counts.proven} proven`);
  }
  if (counts.red > 0) {
    clauses.push(`${counts.red} red ${counts.red === 1 ? 'check' : 'checks'}`);
  }
  if (clauses.length === 0) {
    return `${T} ${T === 1 ? 'turn' : 'turns'} recorded with no limits hit or red checks.`;
  }
  return `${clauses.join(' · ')}.`;
}

/**
 * Returns the primary sentence explaining one step's historical numbers (no fake settings).
 */
export function describeStep(step: Step, counts: LineCounts, jobsAtStep: readonly LineJob[]): StepExplanation {
  const name = STEP_NAMES[step];
  const caption = STEP_CAPTIONS[step];
  const T = counts.turns;

  if (step === 'do') {
    if (T === 0) {
      return { step, name, headline: 'No turns recorded yet.', caption, tone: 'neutral' };
    }
    const headline =
      counts.stopped > 0
        ? `${counts.limit} of ${T} turns hit the limit here, and ${counts.stopped} stopped for good.`
        : counts.limit > 0
          ? `${counts.limit} of ${T} turns hit the limit here; none stopped for good.`
          : `All ${T} turns finished within the limit here.`;
    return {
      step,
      name,
      headline,
      caption,
      tone: isLimitHot(counts) || counts.stopped > 0 ? 'warning' : 'neutral',
    };
  }

  if (step === 'rules') {
    if (T === 0) {
      return { step, name, headline: 'No turns recorded yet.', caption, tone: 'neutral' };
    }
    const headline =
      counts.toRules > 0
        ? `${counts.toCheck} of ${counts.toRules} turns passed saved rules and moved to Check.`
        : 'No turns reached Rules yet.';
    return { step, name, headline, caption, tone: 'neutral' };
  }

  if (step === 'check') {
    if (T === 0) {
      return { step, name, headline: 'No turns recorded yet.', caption, tone: 'neutral' };
    }
    const green = counts.noProof + counts.toProve;
    const headline =
      counts.red > 0
        ? `${green} green, ${counts.red} sent back to Do after a red check.`
        : `${green} green, none sent back.`;
    return {
      step,
      name,
      headline,
      caption,
      tone: counts.red > 0 ? 'danger' : 'neutral',
    };
  }

  if (step === 'prove') {
    if (T === 0) {
      return { step, name, headline: 'No turns recorded yet.', caption, tone: 'neutral' };
    }
    const headline =
      counts.noProof > 0
        ? `${counts.proven} proven; ${counts.noProof} ended green without a proof test.`
        : `${counts.proven} of ${counts.toProve} turns were proven with a failing-first test.`;
    return {
      step,
      name,
      headline,
      caption,
      tone: isNoProofHot(counts) ? 'warning' : 'neutral',
    };
  }

  // You
  const waiting = jobsAtStep.filter((j) => j.state === 'needs_you').length;
  const finished = jobsAtStep.filter((j) => j.state === 'finished').length;
  const headline =
    waiting > 0
      ? `${waiting} ${waiting === 1 ? 'job is' : 'jobs are'} waiting for your answer.`
      : finished > 0
        ? `Nothing needs an answer; ${finished} recent ${finished === 1 ? 'result is' : 'results are'} ready to read.`
        : 'Nothing waiting for you right now.';
  return {
    step,
    name,
    headline,
    caption,
    tone: waiting > 0 ? 'warning' : 'neutral',
  };
}

/**
 * Computes the compact bottleneck/signal readout for the on-demand Harness Diagnostics ledger.
 */
export function buildStepSignals(
  counts: LineCounts,
  jobsByStep: Record<Step, LineJob[]>
): StepSignal[] {
  const T = counts.turns;
  return STEPS.map((step) => {
    const stepJobs = jobsByStep[step] ?? [];
    const activeCount = stepJobs.filter((j) => j.state !== 'finished').length;
    const needsYouCount = stepJobs.filter((j) => j.state === 'needs_you').length;

    if (step === 'do') {
      if (T === 0) {
        return { step, name: 'Do', metric: 'no turns', tone: 'neutral', intensity: 0, activeCount, needsYouCount };
      }
      const hot = isLimitHot(counts);
      const metric =
        counts.stopped > 0
          ? `${counts.limit} limit · ${counts.stopped} stopped`
          : counts.limit > 0
            ? `${counts.limit} hit limit`
            : `${counts.toRules} to rules`;
      return {
        step,
        name: 'Do',
        metric,
        tone: hot || counts.stopped > 0 ? 'warning' : activeCount > 0 ? 'accent' : 'neutral',
        intensity: Math.min(1, counts.limit / Math.max(1, T)),
        activeCount,
        needsYouCount,
      };
    }

    if (step === 'rules') {
      if (T === 0) {
        return { step, name: 'Rules', metric: 'no turns', tone: 'neutral', intensity: 0, activeCount, needsYouCount };
      }
      return {
        step,
        name: 'Rules',
        metric: `${counts.toCheck} passed`,
        tone: activeCount > 0 ? 'accent' : 'neutral',
        intensity: Math.min(1, counts.toCheck / Math.max(1, T)),
        activeCount,
        needsYouCount,
      };
    }

    if (step === 'check') {
      if (T === 0) {
        return { step, name: 'Check', metric: 'no turns', tone: 'neutral', intensity: 0, activeCount, needsYouCount };
      }
      const green = counts.noProof + counts.toProve;
      return {
        step,
        name: 'Check',
        metric: counts.red > 0 ? `${green} green · ${counts.red} red` : `${green} green`,
        tone: counts.red > 0 ? 'danger' : activeCount > 0 ? 'accent' : 'neutral',
        intensity:
          counts.red > 0
            ? Math.max(0.3, Math.min(1, counts.red / Math.max(1, T)))
            : Math.min(1, green / Math.max(1, T)),
        activeCount,
        needsYouCount,
      };
    }

    if (step === 'prove') {
      if (T === 0) {
        return { step, name: 'Prove', metric: 'no turns', tone: 'neutral', intensity: 0, activeCount, needsYouCount };
      }
      const hot = isNoProofHot(counts);
      const metric =
        counts.noProof > 0
          ? `${counts.proven} proven · ${counts.noProof} skipped`
          : `${counts.proven} proven`;
      return {
        step,
        name: 'Prove',
        metric,
        tone: hot ? 'warning' : activeCount > 0 ? 'accent' : 'neutral',
        intensity: hot
          ? Math.min(1, counts.noProof / Math.max(1, T))
          : Math.min(1, counts.proven / Math.max(1, T)),
        activeCount,
        needsYouCount,
      };
    }

    // You
    const finishedCount = stepJobs.filter((j) => j.state === 'finished').length;
    const metric =
      needsYouCount > 0
        ? `${needsYouCount} waiting`
        : finishedCount > 0
          ? `${finishedCount} ready`
          : 'clear';
    return {
      step,
      name: 'You',
      metric,
      tone: needsYouCount > 0 ? 'accent' : 'neutral',
      intensity: needsYouCount > 0 ? 1 : 0,
      activeCount,
      needsYouCount,
    };
  });
}

export function formatMinutes(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  if (safe === 0) return 'now';
  if (safe < 60) return `${safe} min`;
  const hours = Math.floor(safe / 60);
  if (hours < 24) return `${hours} hr`;
  return `${Math.floor(hours / 24)} d`;
}

/**
 * Fallback sample data using the real 22-turn numbers documented in docs/web-line/HANDOFF.md
 * alongside multi-repo × multi-task parallel workflows (queued builds + worktree file overlap).
 */
export const SAMPLE_LINE_DATA: LineData = {
  available: false,
  reason: 'Showing sample data until RAT core is connected.',
  projects: [
    {
      project: 'beauty',
      counts: {
        turns: 15,
        limit: 9,
        stopped: 4,
        toRules: 9,
        toCheck: 9,
        red: 0,
        toProve: 0,
        noProof: 9,
        proven: 0,
      },
      jobs: [
        {
          id: 'sample-5',
          project: 'beauty',
          title: 'Update the claims docs',
          agent: 'claude',
          step: 'you',
          state: 'needs_you',
          note: '6 min',
          question: 'Update the claims page too, or only the README?',
          summary: 'Drafted the README update and paused before editing the public claims page.',
          minutes: 6,
        },
      ],
    },
    {
      project: 'rat',
      counts: emptyCounts(),
      jobs: [
        {
          id: 'sample-1',
          project: 'rat',
          title: 'Fix the red retry test',
          agent: 'claude',
          step: 'do',
          state: 'running',
          note: 'fix 1 of 2',
          summary: 'Second try. The check went red on the retry backoff test, so it came back here.',
          minutes: 1,
        },
        {
          id: 'sample-2',
          project: 'rat',
          title: 'Write the queue docs',
          agent: 'agy',
          step: 'do',
          state: 'queued',
          note: 'waits for Fix the red retry test',
          summary: 'Queued behind the running build turn in rat.',
          minutes: 3,
        },
        {
          id: 'sample-7',
          project: 'rat',
          title: 'Audit CLI exit codes',
          agent: 'claude',
          step: 'check',
          state: 'running',
          note: '35 s',
          relation: 'overhaul-v2 · also touched rat/cli.py',
          summary: 'Running the CLI test suite inside worktree overhaul-v2.',
          minutes: 1,
        },
      ],
    },
    {
      project: 'discrete-messenger',
      counts: emptyCounts(),
      jobs: [
        {
          id: 'sample-8',
          project: 'discrete-messenger',
          title: 'Verify ratchet key rotation',
          agent: 'claude',
          step: 'you',
          state: 'needs_you',
          note: '2 min',
          question: 'Rotate prekeys on every reconnect, or only after a failed decrypt?',
          summary: 'Implemented session rotation hook and paused before changing reconnect policy.',
          minutes: 2,
        },
        {
          id: 'sample-9',
          project: 'discrete-messenger',
          title: 'Add offline queue replay test',
          agent: 'agy',
          step: 'prove',
          state: 'running',
          note: '18 s',
          relation: 'ratchet-wt · imports crypto/session.ts',
          summary: 'Check is green. Confirming the new replay test fails before the patch.',
          minutes: 1,
        },
      ],
    },
    {
      project: 'agent-p',
      counts: {
        turns: 7,
        limit: 2,
        stopped: 0,
        toRules: 6,
        toCheck: 7,
        red: 1,
        toProve: 6,
        noProof: 0,
        proven: 6,
      },
      jobs: [
        {
          id: 'sample-4',
          project: 'agent-p',
          title: 'Read scanned pages',
          agent: 'claude',
          step: 'prove',
          state: 'running',
          note: '12 s',
          summary: 'Green. Now seeing if a test fails without the change.',
          minutes: 0,
        },
      ],
    },
    {
      project: 'tool-lm',
      counts: emptyCounts(),
      jobs: [
        {
          id: 'sample-3',
          project: 'tool-lm',
          title: 'Run the exam',
          agent: 'claude',
          step: 'check',
          state: 'running',
          note: '40 s',
          summary: 'The offline exam suite is running.',
          minutes: 1,
        },
      ],
    },
    {
      project: 'tempotec',
      counts: emptyCounts(),
      jobs: [
        {
          id: 'sample-6',
          project: 'tempotec',
          title: 'Louder headphones',
          agent: 'agy',
          step: 'you',
          state: 'finished',
          note: 'proven',
          summary: 'Done and proven. Nothing for you to answer, only to read.',
          minutes: 14,
        },
      ],
    },
  ],
};
