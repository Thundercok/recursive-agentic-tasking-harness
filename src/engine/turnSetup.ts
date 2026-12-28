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

export function describeSetup(setup: TurnSetup): SetupText {
  const agent = setup.agent && setup.agent !== 'auto' ? setup.agent : 'RAT picks the agent';
  const model = setup.model && setup.model !== 'default' ? setup.model : '';
  const effort = setup.effort === 'auto' ? 'auto effort' : `${setup.effort} effort`;
  const readOnly = READ_ONLY.has(setup.mode);
  return {
    agent: [agent, model, effort].filter(Boolean).join(' · '),
    mode: setup.mode.charAt(0).toUpperCase() + setup.mode.slice(1),
    allows: readOnly ? 'read-only' : setup.mode === 'auto' ? 'RAT picks per message' : 'can edit files',
    readOnly,
  };
}

/** Run logs carry the adapter's own name (`claude_code`); people know the agent. */
export function agentName(agent: string): string {
  const known: Record<string, string> = { claude_code: 'Claude', claude: 'Claude', ollama: 'Ollama', gemini: 'Gemini' };
  return known[agent.toLowerCase()] ?? agent;
}
