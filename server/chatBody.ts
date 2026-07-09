// The chat route reads many optional fields from the request body. A field of the wrong type
// (a number where a string goes, null inside an array) used to throw deep in the handler and
// come back as a 500. This keeps only well-typed values, so bad input is either ignored or
// ends in the route's own 400.

export interface ChatMessageIn {
  role?: string;
  content?: string;
}

export interface ChatAttachmentIn {
  name?: string;
  mimeType?: string;
  data?: string;
  textExcerpt?: string;
}

export interface ChatBody {
  messages?: ChatMessageIn[];
  message?: string;
  history?: ChatMessageIn[];
  attachments?: ChatAttachmentIn[];
  images?: ChatAttachmentIn[];
  textExcerpts?: Array<{ name?: string; excerpt?: string }>;
  projectName?: string;
  mode?: string;
  docNames?: string[];
  bypassDiet?: boolean;
  projectContext?: {
    projectName?: string;
    docNames?: string[];
    activeLane?: string;
  };
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function pick<K extends string>(o: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {};
  for (const k of keys) {
    const v = str(o[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function objList<K extends string>(v: unknown, keys: readonly K[]): Array<Partial<Record<K, string>>> | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter(isObj).map((o) => pick(o, keys));
}

function strList(v: unknown): string[] | undefined {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined;
}

const MSG_KEYS = ['role', 'content'] as const;
const ATT_KEYS = ['name', 'mimeType', 'data', 'textExcerpt'] as const;

export function normalizeChatBody(raw: unknown): ChatBody {
  if (!isObj(raw)) return {};
  const body: ChatBody = {
    messages: objList(raw.messages, MSG_KEYS),
    message: str(raw.message),
    history: objList(raw.history, MSG_KEYS),
    attachments: objList(raw.attachments, ATT_KEYS),
    images: objList(raw.images, ATT_KEYS),
    textExcerpts: objList(raw.textExcerpts, ['name', 'excerpt'] as const),
    projectName: str(raw.projectName),
    mode: str(raw.mode),
    docNames: strList(raw.docNames),
    bypassDiet: raw.bypassDiet === true,
  };
  if (isObj(raw.projectContext)) {
    body.projectContext = {
      ...pick(raw.projectContext, ['projectName', 'activeLane'] as const),
      docNames: strList(raw.projectContext.docNames),
    };
  }
  return body;
}
