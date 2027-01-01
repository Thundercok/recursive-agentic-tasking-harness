import { useEffect } from 'react';
import { apiFetch } from '../engine/apiToken';
import { TurnQueue } from '../engine/turnQueue';
import { readRepoTurn, WAITING_NOTE, type RepoTurnOutcome, type RepoTurnRequest, type RepoTurnView } from '../engine/repoTurn';

const DRAW_EVERY_MS = 250;
const SETTLED_WAIT_MS = 12_000;
/** The error of a turn the user stopped. */
export const STOPPED = 'Stopped. What it already changed in the files stays.';
/** A stopped turn that rat stored: the chat shows it, with what it changed. */
export const STOPPED_STORED = 'Stopped. The turn is in the chat with what it changed (/undo reverts it).';

const listening = new Map<string, Set<AbortController>>();
/** Turns this page started that are still under way, whoever started them (a step, the next-action fix…). */
let underWay = 0;

export function turnsUnderWay(): number {
  return underWay;
}
// Serialize follow-ups within a chat in submission order. Other chats still run independently.
const queue = new TurnQueue();

/** Ends the turns of a chat that this page started: the server stops the agent once nobody listens. False when there is none. */
export function stopRepoTurns(chatId: string): boolean {
  const mine = listening.get(chatId);
  if (!mine?.size) return false;
  mine.forEach((ctl) => ctl.abort());
  return true;
}

/** Stops a chat that runs by itself, as one opened by another chat does, and all it opened. Returns the error, or "". */
export async function stopChatElsewhere(project: string, chatId: string): Promise<string> {
  try {
    const res = await apiFetch('/api/rat/turn/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project, chatId }),
    });
    const data = (await res.json().catch(() => null)) as { ok?: boolean; stopped?: number; error?: string } | null;
    if (res.ok && data?.stopped === 0) return 'Nothing was running in this chat any more.';
    return res.ok && data?.ok ? '' : data?.error || `It could not be stopped (${res.status}).`;
  } catch {
    return 'Could not reach the server.';
  }
}

/**
 * Runs one turn in a chat's own repo. Every turn the page starts goes through here, so that Stop
 * (`stopRepoTurns`) can end it and the page asks before it is left while one runs.
 */
/** The page's own key for a turn: after Stop it asks the server by it whether the turn ran. */
function newTurnKey(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `turn_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** After Stop: whether the turn ran and is stored in the chat, once its process has ended. null when unknown. */
async function askStoppedTurn(turnKey: string): Promise<boolean | null> {
  try {
    const res = await apiFetch('/api/rat/turn/settled', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ turnKey }),
      signal: AbortSignal.timeout(SETTLED_WAIT_MS), // the server answers within about 8 s
    });
    const data = (await res.json().catch(() => null)) as { ran?: unknown } | null;
    return res.ok && typeof data?.ran === 'boolean' ? data.ran : null;
  } catch {
    return null;
  }
}

/** The chat read again: the content of its last message from the user, or null. */
export async function lastUserMessageOf(project: string, chatId: string): Promise<string | null> {
  try {
    const res = await apiFetch(`/api/rat/chat?project=${encodeURIComponent(project)}&chatId=${encodeURIComponent(chatId)}`);
    const data = (await res.json().catch(() => null)) as { messages?: Array<{ role?: unknown; content?: unknown }> } | null;
    const users = (res.ok && Array.isArray(data?.messages) ? data.messages : []).filter((m) => m.role === 'user');
    const last = users[users.length - 1];
    return typeof last?.content === 'string' ? last.content : null;
  } catch {
    return null;
  }
}

export async function startRepoTurn(
  request: RepoTurnRequest,
  onView: (view: RepoTurnView) => void
): Promise<RepoTurnOutcome> {
  const turnKey = request.turnKey ?? newTurnKey();
  const ctl = new AbortController();
  const mine = listening.get(request.chatId) ?? new Set();
  listening.set(request.chatId, mine.add(ctl));
  const failed = (error: string): RepoTurnOutcome => ({ ok: false, saved: false, text: '', agent: '', note: '', error });
  underWay += 1;
  let drawnAt = 0;
  let steps = 0;
  const key = JSON.stringify([request.project, request.chatId]);
  const { previous, release } = queue.reserve(key);
  try {
    if (previous) {
      onView({ text: '', agent: '', note: WAITING_NOTE });
      await previous;
    }
    // Stopped while it waited for the turn before it: never sent
    if (ctl.signal.aborted) return { ...failed(STOPPED), stopped: { ran: false } };
    const res = await apiFetch('/api/rat/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request, turnKey }),
      signal: ctl.signal,
    });
    if (!res.ok || !res.body) {
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      return failed(data?.error || `The turn could not start (${res.status}).`);
    }
    return await readRepoTurn(res.body, (view) => {
      const now = performance.now();
      const stepped = (view.familySteps ?? 0) !== steps;
      if (now - drawnAt < DRAW_EVERY_MS && !stepped) return;
      steps = view.familySteps ?? 0;
      drawnAt = now;
      onView(view);
    });
  } catch {
    if (!ctl.signal.aborted) return failed('Could not reach the server.');
    // Stopped: rat stores the turn unless it had not started, so the page must not take it as never sent
    return { ...failed(STOPPED), stopped: { ran: await askStoppedTurn(turnKey) } };
  } finally {
    release();
    mine.delete(ctl);
    if (!mine.size) listening.delete(request.chatId);
    underWay -= 1;
  }
}

/** Runs turns in the steps' own repos. Several may run; the server queues those that share a folder. */
export function useRepoTurns() {
  // Leaving the page ends its turns on the server, so ask first
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (underWay > 0) e.preventDefault();
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, []);

  return startRepoTurn;
}
