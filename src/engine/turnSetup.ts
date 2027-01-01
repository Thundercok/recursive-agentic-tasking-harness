/** What the next message runs with: which agent, model, effort and mode. */

export interface TurnSetup {
  agent: string | null;
  model: string | null;
  mode: string;
  effort: string;
}

export interface SetupText {
  /** `claude · sonnet · high effort` */
  agent: string;
  /** `Build` */
  mode: string;
  /** What that mode may do to the files. */
  allows: string;
  readOnly: boolean;
}

const READ_ONLY = new Set(['plan', 'architect', 'ask']); // enforced by RAT, not only asked for

/**
 * The mode of the message after this one. A read-only mode kept on until it was switched off, for every chat: answers to
 * a plan ("yes, write it") were sent read-only as well, and the agent could only say that it may not.
 */
export function modeAfterSend<M extends string>(mode: M): M | 'build' {
  return READ_ONLY.has(mode) ? 'build' : mode;
}

export function describeSetup(setup: TurnSetup): SetupText {
  const agent = setup.agent && setup.agent !== 'auto' ? agentName(setup.agent) : 'RAT auto-routes';
  const model = setup.model && setup.model !== 'default' ? setup.model : '';
  const effort = setup.effort === 'auto' ? 'auto effort' : `${setup.effort} effort`;
  const readOnly = READ_ONLY.has(setup.mode);
  return {
    agent: [agent, model, effort].filter(Boolean).join(' · '),
    mode: setup.mode.charAt(0).toUpperCase() + setup.mode.slice(1),
    allows: readOnly ? 'read-only, this message' : setup.mode === 'auto' ? 'RAT picks per message' : 'can edit files',
    readOnly,
  };
}

/** Run logs carry the adapter's own name (`claude_code`); people know the agent. */
export function agentName(agent: string): string {
  const known: Record<string, string> = {
    claude_code: 'Claude',
    claude: 'Claude',
    codex: 'Codex CLI',
    ollama: 'Ollama',
    gemini: 'Gemini CLI',
    'agy-claude': 'Claude (Antigravity)',
    'agy-gemini': 'Gemini (Antigravity)',
    'agy-orch': 'RAT router',
    'agy-cheap': 'Low-cost route',
  };
  return known[agent.toLowerCase()] ?? agent;
}
