/** The models of every agent as one list to pick from. A model's effort levels (`…-low`, `…-high`) are one entry. */
import type { CliEffort, CliLane } from './workGraphCli';

export interface ModelItem {
  slug: string;
  label: string;
}

export interface AgentModels {
  agent: CliLane;
  models: ModelItem[];
}

export interface ModelPick {
  agent: CliLane;
  /** The slug without its effort; empty for the agent's default. */
  stem: string;
  label: string;
  /** Slug per effort; empty when the name carries none and the agent takes any effort. */
  tiers: Partial<Record<CliEffort, string>>;
}

const TIERS: readonly CliEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const TIER_END = /-(low|medium|high|xhigh|max)$/;

/** Their CLI takes no effort level (rat/commands/cmd_settings.py). */
const NO_EFFORT = new Set<CliLane>(['ollama', 'gemini']);

const CODEX_TIERS: readonly CliEffort[] = ['low', 'medium', 'high', 'xhigh'];

export const DEFAULT_PICKER_AGENTS: readonly CliLane[] = [
  'auto',
  'claude',
  'codex',
  'agy-gemini',
  'agy-claude',
  'agy-orch',
  'ollama',
  'gemini',
  'agy-cheap',
];

export const AGENT_LABEL: Record<CliLane, string> = {
  auto: 'Auto',
  claude: 'Claude Code',
  codex: 'Codex CLI',
  'agy-gemini': 'Gemini (Antigravity)',
  'agy-claude': 'Claude (Antigravity)',
  'agy-orch': 'RAT router',
  'agy-cheap': 'Low-cost route',
  gemini: 'Gemini CLI',
  ollama: 'Local (Ollama)',
};

export const AGENT_SHORT_LABEL: Record<CliLane, string> = {
  auto: 'Auto',
  claude: 'Claude Code',
  codex: 'Codex',
  'agy-gemini': 'Agy · Gemini',
  'agy-claude': 'Agy · Claude',
  'agy-orch': 'RAT router',
  'agy-cheap': 'Low-cost',
  gemini: 'Gemini CLI',
  ollama: 'Ollama',
};

export function modelStem(slug: string): string {
  return slug.replace(TIER_END, '');
}

export function modelPicks(groups: readonly AgentModels[]): ModelPick[] {
  const out: ModelPick[] = [];
  for (const { agent, models } of groups) {
    out.push({ agent, stem: '', label: 'Default', tiers: {} });
    const byStem = new Map<string, ModelPick>();
    for (const { slug, label } of models) {
      if (!slug || slug === 'default') continue;
      const tier = (agent.startsWith('agy-') ? TIER_END.exec(slug)?.[1] : undefined) as CliEffort | undefined;
      const stem = tier ? modelStem(slug) : slug;
      let pick = byStem.get(stem);
      if (!pick) {
        pick = { agent, stem, label: label.replace(tier ? /\s*\((low|medium|high|xhigh|max)\)$/i : /\s*\((latest|local)\)$/i, ''), tiers: {} };
        byStem.set(stem, pick);
        out.push(pick);
      }
      if (tier) pick.tiers[tier] = slug;
    }
  }
  return out;
}

export function filterPicks(picks: readonly ModelPick[], query: string): ModelPick[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...picks];
  return picks.filter((p) => {
    const text = `${p.label} ${p.stem} ${p.agent} ${AGENT_LABEL[p.agent]}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The efforts this model can run at. */
export function effortsOf(pick: ModelPick | undefined): readonly CliEffort[] {
  if (!pick) return TIERS;
  if (NO_EFFORT.has(pick.agent)) return [];
  if (pick.agent === 'codex') return CODEX_TIERS;
  const own = TIERS.filter((t) => pick.tiers[t]);
  return own.length > 0 ? own : TIERS;
}

/** The efforts an agent (and optional selected model) supports. */
export function effortsForAgent(agent: CliLane, pick?: ModelPick): readonly CliEffort[] {
  if (NO_EFFORT.has(agent)) return [];
  if (agent === 'codex') return CODEX_TIERS;
  if (pick && pick.agent === agent) return effortsOf(pick);
  return TIERS;
}

/** Ordered agent chips for the dock popover: always starts with Auto, includes active agent even if non-standard. */
export function pickerAgents(groups: readonly AgentModels[] | null, activeAgent: CliLane): CliLane[] {
  const out: CliLane[] = ['auto'];
  const base: readonly CliLane[] = [...DEFAULT_PICKER_AGENTS, ...(groups ?? []).map((g) => g.agent)];
  for (const a of base) {
    if (!out.includes(a)) out.push(a);
  }
  if (!out.includes(activeAgent)) out.push(activeAgent);
  return out;
}

/** Models belonging to one agent lane. */
export function picksForAgent(picks: readonly ModelPick[], agent: CliLane): ModelPick[] {
  if (agent === 'auto') return [];
  return picks.filter((p) => p.agent === agent);
}

/** Next setup when switching agent chips: resets incompatible model, keeps or clamps effort. */
export function switchAgentSetup(
  nextAgent: CliLane,
  currentAgent: CliLane,
  currentModel: string,
  currentEffort: CliEffort,
): { agent: CliLane; model: string; effort: CliEffort } {
  const allowed = effortsForAgent(nextAgent);
  let effort = currentEffort;
  if (allowed.length > 0 && !allowed.includes(effort)) {
    const at = TIERS.indexOf(effort);
    effort = [...allowed].reverse().find((t) => TIERS.indexOf(t) <= at) ?? allowed[0];
  }
  if (nextAgent === 'auto') {
    return { agent: 'auto', model: '', effort };
  }
  return {
    agent: nextAgent,
    model: nextAgent === currentAgent ? currentModel : '',
    effort,
  };
}

/** What to run for a pick: the wanted effort, else the nearest lower one the model has, else its lowest. */
export function resolvePick(pick: ModelPick, effort: CliEffort): { model: string; effort: CliEffort } {
  const own = TIERS.filter((t) => pick.tiers[t]);
  if (own.length === 0) {
    const allowed = effortsForAgent(pick.agent);
    if (allowed.length > 0 && !allowed.includes(effort)) {
      const at = TIERS.indexOf(effort);
      const best = [...allowed].reverse().find((t) => TIERS.indexOf(t) <= at) ?? allowed[0];
      return { model: pick.stem, effort: best };
    }
    return { model: pick.stem, effort };
  }
  const at = TIERS.indexOf(effort);
  const best = [...own].reverse().find((t) => TIERS.indexOf(t) <= at) ?? own[0];
  return { model: pick.tiers[best]!, effort: best };
}

export function currentPick(picks: readonly ModelPick[], agent: CliLane, model: string): ModelPick | undefined {
  return picks.find((p) => p.agent === agent && p.stem === (agent.startsWith('agy-') ? modelStem(model) : model));
}
