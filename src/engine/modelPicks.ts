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

export const AGENT_LABEL: Record<CliLane, string> = {
  auto: 'Auto',
  claude: 'Claude Code',
  'agy-gemini': 'Antigravity · Gemini',
  'agy-claude': 'Antigravity · Claude',
  'agy-orch': 'Antigravity · Orchestrator',
  'agy-cheap': 'Antigravity · cheapest',
  gemini: 'Gemini CLI',
  ollama: 'Local (Ollama)',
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
      const tier = TIER_END.exec(slug)?.[1] as CliEffort | undefined;
      const stem = modelStem(slug);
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
  const own = TIERS.filter((t) => pick.tiers[t]);
  return own.length > 0 ? own : TIERS;
}

/** What to run for a pick: the wanted effort, else the nearest lower one the model has, else its lowest. */
export function resolvePick(pick: ModelPick, effort: CliEffort): { model: string; effort: CliEffort } {
  const own = TIERS.filter((t) => pick.tiers[t]);
  if (own.length === 0) return { model: pick.stem, effort };
  const at = TIERS.indexOf(effort);
  const best = [...own].reverse().find((t) => TIERS.indexOf(t) <= at) ?? own[0];
  return { model: pick.tiers[best]!, effort: best };
}

export function currentPick(picks: readonly ModelPick[], agent: CliLane, model: string): ModelPick | undefined {
  return picks.find((p) => p.agent === agent && p.stem === modelStem(model));
}
