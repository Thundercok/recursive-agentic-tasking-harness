export type CliCommandCategory = 'run' | 'session' | 'diagnostics' | 'routing' | 'graph';

export interface WorkGraphCliCommandDef {
  name: string;
  aliases?: readonly string[];
  category: CliCommandCategory;
  usage: string;
  summary: string;
  /** Whether this command operates directly on the currently focused node/session. */
  nodeScoped?: boolean;
}

export const CLI_CATEGORY_LABELS: Record<CliCommandCategory, string> = {
  run: 'Run & Modes',
  session: 'Session & Diet',
  diagnostics: 'Diagnostics & Quotas',
  routing: 'Routing & Models',
  graph: 'Graph & Branches',
};

export const WORK_GRAPH_CLI_COMMANDS: readonly WorkGraphCliCommandDef[] = [
  // Run & Modes
  { name: 'build', aliases: ['b'], category: 'run', usage: '/build [prompt]', summary: 'Switch to Build mode (edit + run checks)' },
  { name: 'plan', aliases: ['p'], category: 'run', usage: '/plan [prompt]', summary: 'Switch to Plan mode (plan before editing)' },
  { name: 'architect', aliases: ['arch'], category: 'run', usage: '/architect [prompt]', summary: 'Switch to Architect mode (design & review)' },
  { name: 'ask', category: 'run', usage: '/ask [question]', summary: 'Switch to Ask mode (read-only Q&A)' },
  { name: 'effort', aliases: ['e'], category: 'run', usage: '/effort <low|medium|high|xhigh|max>', summary: 'Set reasoning effort level' },
  { name: 'race', category: 'run', usage: '/race <lane1> <lane2> <prompt>', summary: 'Race 2 lanes side-by-side on the same task' },
  { name: 'retry', aliases: ['r'], category: 'run', usage: '/retry', summary: 'Retry the active or failed node', nodeScoped: true },
  { name: 'cancel', aliases: ['stop', 'x'], category: 'run', usage: '/cancel', summary: 'Cancel the currently running request' },
  { name: 'steer', category: 'run', usage: '/steer <instruction>', summary: 'Send a follow-up instruction after the current turn', nodeScoped: true },
  { name: 'queue', category: 'run', usage: '/queue <prompt>', summary: 'Queue a follow-up message in the focused chat', nodeScoped: true },
  { name: 'check', category: 'run', usage: '/check', summary: 'Run or inspect project check command & verdict' },
  { name: 'diff', aliases: ['d'], category: 'run', usage: '/diff', summary: 'Open expandable file diffs for the focused node', nodeScoped: true },
  { name: 'undo', aliases: ['u'], category: 'run', usage: '/undo [apply]', summary: 'Check or apply non-destructive reverse-patch undo' },
  { name: 'rewind', category: 'run', usage: '/rewind', summary: 'Undo last canvas graph edit (⌘Z)' },

  // Session & Context Diet
  { name: 'handoff', aliases: ['h'], category: 'session', usage: '/handoff', summary: 'Compress history into a clean handoff brief', nodeScoped: true },
  { name: 'compact', aliases: ['c'], category: 'session', usage: '/compact', summary: 'Compact conversation history while preserving decisions', nodeScoped: true },
  { name: 'trim', aliases: ['t'], category: 'session', usage: '/trim', summary: 'Trim bloated turns to cut token burn', nodeScoped: true },
  { name: 'lean', category: 'session', usage: '/lean [on|off]', summary: 'Toggle Lean mode (compact prompts & responses)' },
  { name: 'diet', category: 'session', usage: '/diet [on|off]', summary: 'Toggle Token Diet auto-compression & view savings' },
  { name: 'assist', category: 'session', usage: '/assist [on|off]', summary: 'Toggle proactive RAT Assist suggestions' },
  { name: 'health', aliases: ['doctor', 'fix-chat'], category: 'session', usage: '/health', summary: 'Run 5-signal chat health diagnosis & prescription' },
  { name: 'rename', category: 'session', usage: '/rename <new title>', summary: 'Rename the focused node or branch', nodeScoped: true },
  { name: 'shelve', aliases: ['archive'], category: 'session', usage: '/shelve', summary: 'Shelve (archive) the focused node off the foreground', nodeScoped: true },
  { name: 'unarchive', aliases: ['restore'], category: 'session', usage: '/unarchive', summary: 'Open shelved drawer to restore archived nodes' },
  { name: 'pin', category: 'session', usage: '/pin', summary: 'Mark the focused node as pinned/settled', nodeScoped: true },

  // Routing & Models
  { name: 'agent', aliases: ['a', 'lane'], category: 'routing', usage: '/agent <auto|claude|codex|agy-claude|agy-gemini|agy-orch|agy-cheap|gemini|ollama>', summary: 'Switch execution lane / backend agent' },
  { name: 'model', aliases: ['m'], category: 'routing', usage: '/model <slug>', summary: 'Pin a specific model from the live catalog' },
  { name: 'router', category: 'routing', usage: '/router', summary: 'Inspect adaptive routing policy & lane selection' },
  { name: 'ladder', category: 'routing', usage: '/ladder', summary: 'Show model fallback ladder & runtime availability' },
  { name: 'budget', category: 'routing', usage: '/budget [amount]', summary: 'Inspect or configure session spend budget cap' },

  // Diagnostics & Quotas
  { name: 'status', aliases: ['s'], category: 'diagnostics', usage: '/status', summary: 'Show runtimes, route, health, and token diet status' },
  { name: 'vitals', aliases: ['v'], category: 'diagnostics', usage: '/vitals', summary: 'Show live system & workspace vitals' },
  { name: 'efficiency', aliases: ['eff'], category: 'diagnostics', usage: '/efficiency', summary: 'Show token efficiency & diet savings report' },
  { name: 'history', category: 'diagnostics', usage: '/history', summary: 'Show recent RAT CLI run history' },
  { name: 'quota', aliases: ['q'], category: 'diagnostics', usage: '/quota', summary: 'Inspect per-lane quota usage & reset timers' },
  { name: 'cost', category: 'diagnostics', usage: '/cost', summary: 'Show session token cost & estimated burn rate' },
  { name: 'ps', aliases: ['jobs'], category: 'diagnostics', usage: '/ps', summary: 'List background RAT jobs and daemon workers' },
  { name: 'skills', category: 'diagnostics', usage: '/skills', summary: 'List installed RAT skills in this workspace' },
  { name: 'env', category: 'diagnostics', usage: '/env', summary: 'Inspect configured provider keys (masked — no secrets)' },
  { name: 'projects', category: 'diagnostics', usage: '/projects', summary: 'List repositories discovered in Work Graph' },
  { name: 'help', aliases: ['?'], category: 'diagnostics', usage: '/help', summary: 'Open CLI Command & Control Center' },

  // Graph & Branches
  { name: 'branch', category: 'graph', usage: '/branch <title>', summary: 'Fork a new child branch from the focused node', nodeScoped: true },
  { name: 'merge', category: 'graph', usage: '/merge', summary: 'Open 2→1 Branch Merge confirmation for selected branches' },
  { name: 'group', aliases: ['g'], category: 'graph', usage: '/group [title]', summary: 'Group selected nodes into a named visual cluster' },
  { name: 'autogroup', category: 'graph', usage: '/autogroup', summary: 'Auto-group nodes by subsystem, shared files, and lifecycle' },
] as const;

export const CLI_LANES = [
  'auto',
  'claude',
  'codex',
  'agy-claude',
  'agy-gemini',
  'agy-orch',
  'agy-cheap',
  'gemini',
  'ollama',
] as const;

export type CliLane = (typeof CLI_LANES)[number];

export const CLI_MODES = ['build', 'plan', 'architect', 'ask'] as const;
export type CliMode = (typeof CLI_MODES)[number];

export const CLI_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type CliEffort = (typeof CLI_EFFORTS)[number];

export interface ParsedSlashCommand {
  command: string;
  def: WorkGraphCliCommandDef | null;
  args: string[];
  rawArg: string;
}

const COMMAND_LOOKUP = new Map<string, WorkGraphCliCommandDef>();
for (const def of WORK_GRAPH_CLI_COMMANDS) {
  COMMAND_LOOKUP.set(def.name, def);
  for (const alias of def.aliases ?? []) {
    COMMAND_LOOKUP.set(alias, def);
  }
}

export function parseWorkGraphSlashCommand(input: string): ParsedSlashCommand | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return null;

  const body = trimmed.slice(1).trim();
  if (!body) {
    return { command: 'help', def: COMMAND_LOOKUP.get('help') ?? null, args: [], rawArg: '' };
  }

  const spaceIdx = body.search(/\s/);
  const head = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)).toLowerCase();
  const rawArg = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1).trim();
  const args = rawArg ? rawArg.split(/\s+/).filter(Boolean) : [];
  const def = COMMAND_LOOKUP.get(head) ?? null;

  return {
    command: def ? def.name : head,
    def,
    args,
    rawArg,
  };
}

export function filterCliCommands(input: string, limit = 10): WorkGraphCliCommandDef[] {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return [];

  const body = trimmed.slice(1).trim().toLowerCase();
  // Stop suggesting once the user has already typed an exact command + space + arguments
  if (body.includes(' ')) {
    const head = body.split(/\s+/)[0];
    const exact = COMMAND_LOOKUP.get(head);
    return exact ? [exact] : [];
  }

  if (!body) {
    return WORK_GRAPH_CLI_COMMANDS.slice(0, limit);
  }

  const scored: Array<{ def: WorkGraphCliCommandDef; score: number }> = [];
  for (const def of WORK_GRAPH_CLI_COMMANDS) {
    let score = 0;
    const aliases = def.aliases ?? [];
    if (def.name === body || aliases.includes(body)) score = 100;
    else if (def.name.startsWith(body) || aliases.some((a) => a.startsWith(body))) score = 80;
    else if (def.name.includes(body)) score = 55;
    else if (def.summary.toLowerCase().includes(body) || def.category.includes(body)) score = 30;
    if (score > 0) scored.push({ def, score });
  }

  scored.sort((a, b) => b.score - a.score || a.def.name.localeCompare(b.def.name));
  return scored.slice(0, limit).map((s) => s.def);
}
