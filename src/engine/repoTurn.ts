/** A turn in the chat's own repo folder: what /api/rat/turn sends back, one server event at a time. */

export interface RepoTurnRequest {
  /** The page's own key for this turn, so that after Stop it can ask whether the turn ran (set by startRepoTurn). */
  turnKey?: string;
  /** Repo name or folder. */
  project: string;
  /** The step's id on the canvas is the id of its RAT chat. */
  chatId: string;
  prompt: string;
  title?: string;
  agent?: string;
  model?: string;
  mode?: string;
  effort?: string;
  /** Chats this one follows; a new chat runs in the folder they work in. */
  beside?: string[];
  /** Run in a copy of the folder; the diff waits for /apply. */
  worktree?: boolean;
}

export interface RepoTurnView {
  text: string;
  agent: string;
  /** What it is doing now, until there is text to show. */
  note: string;
  /** Grows when a smaller chat starts or the chat goes on with their results: the graph has something new to show. */
  familySteps?: number;
}

export interface RepoTurnOutcome extends RepoTurnView {
  ok: boolean;
  error: string;
  /** RAT wrote the turn into the chat, so the chat itself now shows it. */
  saved: boolean;
  /** The agent's limit was empty, so it never saw the message. */
  refused?: boolean;
  /** Stubs are on: a placeholder reply, no agent ran and RAT saved nothing. */
  stub?: boolean;
  /** The user stopped it. `ran`: the server's word on whether the turn ran and is in the chat (null: it can't tell). */
  stopped?: { ran: boolean | null };
}

/** The words the user typed, without the "[repo] " the Desk puts in front. */
const typedWords = (s: string): string => s.replace(/^\[[^\]\n]{1,200}\] /, '').trim();

/**
 * After Stop: is the turn in the chat? rat stores a stopped turn (ended "cancelled", with what it changed) unless it
 * was still waiting for its folder. `ran` is the server's word; when it can't tell (null), the chat read again decides:
 * its last message from the user is this prompt. Only a turn that is not in the chat goes back in the box.
 */
export function stoppedTurnStored(ran: boolean | null, lastUserMessage: string | null, prompt: string): boolean {
  if (ran !== null) return ran;
  return lastUserMessage !== null && typedWords(lastUserMessage) === typedWords(prompt);
}

/** Like the chat ids RAT makes itself: c- and six hex digits. */
export function newChatId(random: () => number = Math.random): string {
  return `c-${Math.floor(random() * 0x1000000)
    .toString(16)
    .padStart(6, '0')}`;
}

/** Turns in one folder go one after the other. */
export const WAITING_NOTE = 'Waiting for another step to finish…';

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

export async function readRepoTurn(
  body: ReadableStream<Uint8Array>,
  onView: (view: RepoTurnView) => void
): Promise<RepoTurnOutcome> {
  const view: RepoTurnView = { text: '', agent: '', note: 'Starting…' };
  let outcome: RepoTurnOutcome | null = null;

  const take = (frame: string) => {
    let event = '';
    let raw = '';
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) raw += line.slice(5).trim();
    }
    if (!raw) return;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return; // half a frame from a cut connection
    }
    if (event === 'delta') view.text += text(data.text);
    else if (event === 'route') {
      view.agent = text(data.agent) || view.agent;
      if (view.note === WAITING_NOTE) view.note = 'Starting…';
    }
    else if (event === 'queued') view.note = WAITING_NOTE;
    else if (event === 'family') {
      const part = `${Number(data.ended ?? 0) + 1} of ${Number(data.total ?? 0)}`;
      view.text = `${view.text.trimEnd()}\n\n${data.wakes ? '↳ joining the parts…' : `↳ ${text(data.name) || 'smaller chat'} (${part})…`}\n\n`.trimStart();
      view.familySteps = (view.familySteps ?? 0) + 1;
    }
    else if (event === 'tool') view.note = `${text(data.verb)} ${text(data.detail)}`.trim() || view.note;
    else if (event === 'error') {
      outcome = { ...view, ok: false, saved: false, error: text(data.error) || 'The turn failed.' };
      return;
    } else if (event === 'result') {
      if (data.ok === false) {
        outcome = { ...view, ok: false, saved: false, error: text(data.error) || 'The turn failed.' };
        return;
      }
      const done = (data.outcome ?? {}) as Record<string, unknown>;
      outcome = {
        ...view,
        text: text(done.response) || view.text,
        agent: text(done.agent) || view.agent,
        ok: true,
        saved: data.stub !== true,
        ...(data.stub === true ? { stub: true } : {}),
        ...(data.refused === true ? { refused: true } : {}),
        error: '',
      };
      return;
    } else return;
    onView({ ...view });
  };

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = done ? '' : (frames.pop() ?? '');
    frames.forEach(take);
    if (done) break;
  }
  return outcome ?? { ...view, ok: false, saved: false, error: 'The connection ended before the turn did.' };
}
