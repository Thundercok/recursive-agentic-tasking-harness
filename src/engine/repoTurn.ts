/** A turn in the chat's own repo folder: what /api/rat/turn sends back, one server event at a time. */

export interface RepoTurnRequest {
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
  /** What it did so far, oldest first. */
  steps?: string[];
}

export interface RepoTurnOutcome extends RepoTurnView {
  ok: boolean;
  error: string;
  /** RAT wrote the turn into the chat, so the chat itself now shows it. */
  saved: boolean;
  /** The agent's limit was empty, so it never saw the message. */
  refused?: boolean;
}

/** Like the chat ids RAT makes itself: c- and six hex digits. */
export function newChatId(random: () => number = Math.random): string {
  return `c-${Math.floor(random() * 0x1000000)
    .toString(16)
    .padStart(6, '0')}`;
}

/** Turns in one folder go one after the other. */
export const WAITING_NOTE = 'Waiting for another step to finish…';

const STEP_WORDS: Record<string, string> = {
  read: 'Reading',
  write: 'Writing',
  edit: 'Changing',
  run: 'Running',
  search: 'Searching for',
  plan: 'Planning',
  delegate: 'Asking another agent:',
};

/** `edit tip.py` is the adapters' shorthand; the first thing a person sees an agent do should read as a sentence. */
function stepInWords(verb: string, detail: string): string {
  return `${STEP_WORDS[verb.toLowerCase()] ?? verb} ${detail}`.trim();
}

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
    else if (event === 'tool') {
      const step = stepInWords(text(data.verb), text(data.detail));
      if (step && step !== view.steps?.at(-1)) view.steps = [...(view.steps ?? []), step];
      view.note = step || view.note;
    }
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
        saved: true,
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
