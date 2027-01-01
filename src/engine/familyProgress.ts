/** Live progress of the smaller chats a web turn opened, while the folder's runner (rat.desk_children) works on them.
 * The runner works after the turn's process has ended, so the page reads the progress from the line data
 * (/api/rat/line), which lists every smaller chat with the chat that opened it (`openedBy`) and its state. */

import { apiFetch } from './apiToken';
import { agentLine } from './agentLine';
import type { LineData, LineJob } from './line';

export interface FamilyProgress {
  /** Smaller chats of this request that have ended, and how many there are. */
  ended: number;
  total: number;
  /** The smaller chats running now, by name. */
  running: string[];
  /** A chat of this request is running again with the results of the smaller chats it opened. */
  joining: boolean;
  /** Something is still to run or to join: the runner is not done with this request. */
  active: boolean;
}

const nameOf = (job: LineJob): string => agentLine(job) || 'smaller chat';

/** Reads the smaller chats of `chatId` (and of those, and so on) from the line data, or null when it opened none. */
export function familyProgress(line: Pick<LineData, 'projects'>, chatId: string): FamilyProgress | null {
  const jobs = line.projects.flatMap((p) => [...p.jobs, ...(p.home ? [p.home] : [])]).filter((j) => !j.archived);
  const family = new Set([chatId]);
  const kids: LineJob[] = [];
  for (let grew = true; grew; ) {
    grew = false;
    for (const j of jobs) {
      if (j.openedBy && family.has(j.openedBy) && !family.has(j.id)) {
        family.add(j.id);
        kids.push(j);
        grew = true;
      }
    }
  }
  if (!kids.length) return null;
  const ended = kids.filter((j) => j.state === 'finished').length;
  const running = kids.filter((j) => j.state === 'running').map(nameOf);
  const waiting = kids.some((j) => j.state === 'queued');
  const parents = new Set(kids.map((j) => j.openedBy));
  const joining = jobs.some((j) => parents.has(j.id) && j.state === 'running') && running.length === 0 && !waiting;
  // A smaller chat that asks waits for the user: nothing runs until it is answered.
  return { ended, total: kids.length, running, joining, active: running.length > 0 || waiting || joining };
}

/** The lines the reply shows for one progress reading, as gui-energy showed them for its `family` events. */
export function familyLines(p: FamilyProgress): string[] {
  const lines = p.running.map((name) => `${name} (${Math.min(p.ended + 1, p.total)} of ${p.total})…`);
  if (p.joining) lines.push('↳ joining the parts…');
  return lines;
}

const POLL_MS = 1500;

async function readLine(): Promise<LineData | null> {
  try {
    const res = await apiFetch('/api/rat/line?archived=0', { signal: AbortSignal.timeout(20_000) });
    const data = (await res.json().catch(() => null)) as LineData | null;
    return res.ok && data?.available && Array.isArray(data.projects) ? data : null;
  } catch {
    return null;
  }
}

/**
 * After a web turn: follows its smaller chats until the runner is done with them, calling `onProgress` whenever
 * something changes. Ends at once when the turn opened none.
 */
export async function followFamily(chatId: string, onProgress: (p: FamilyProgress) => void): Promise<void> {
  let last = '';
  let misses = 0;
  for (;;) {
    const line = await readLine();
    if (!line) {
      if (++misses >= 3) return;
    }
    const p = line && chatId ? familyProgress(line, chatId) : null;
    if (p) {
      const key = JSON.stringify([p.ended, p.running, p.joining, p.active]);
      if (key !== last) {
        last = key;
        if (p.running.length || p.joining) onProgress(p);
      }
      if (!p.active) return;
    } else if (line) {
      return; // none opened, or they were told to the chat that opened them
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}
