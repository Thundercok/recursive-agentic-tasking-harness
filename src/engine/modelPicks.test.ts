import assert from 'node:assert/strict';
import test from 'node:test';
import {
  currentPick,
  effortsForAgent,
  effortsOf,
  filterPicks,
  modelPicks,
  pickerAgents,
  picksForAgent,
  resolvePick,
  switchAgentSetup,
  type AgentModels,
} from './modelPicks.ts';

const GROUPS: AgentModels[] = [
  { agent: 'claude', models: [{ slug: 'default', label: 'default (lane standard)' }, { slug: 'opus', label: 'Claude Opus (latest)' }] },
  {
    agent: 'agy-gemini',
    models: [
      { slug: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
      { slug: 'gemini-4-neon-low', label: 'Gemini Neon (Low)' },
      { slug: 'gemini-4-carbon-medium', label: 'Gemini Carbon (Medium)' },
    ],
  },
  { agent: 'ollama', models: [{ slug: 'qwen3:4b', label: 'qwen3:4b (local)' }] },
];
const picks = modelPicks(GROUPS);

test('the effort levels of a model are one entry, and every agent has a default', () => {
  assert.deepEqual(picks.map((p) => `${p.agent}/${p.label}`), [
    'claude/Default', 'claude/Claude Opus', 'agy-gemini/Default', 'agy-gemini/Gemini Neon', 'agy-gemini/Gemini Carbon',
    'ollama/Default', 'ollama/qwen3:4b',
  ]);
});

test('a pick runs at the wanted effort, or the nearest one the model has', () => {
  const neon = currentPick(picks, 'agy-gemini', 'gemini-4-neon-low')!;
  assert.deepEqual(resolvePick(neon, 'high'), { model: 'gemini-4-neon-high', effort: 'high' });
  assert.deepEqual(resolvePick(neon, 'max'), { model: 'gemini-4-neon-high', effort: 'high' });
  assert.deepEqual(resolvePick(neon, 'medium'), { model: 'gemini-4-neon-low', effort: 'low' });
  assert.deepEqual(resolvePick(currentPick(picks, 'agy-gemini', 'gemini-4-carbon-medium')!, 'low'), { model: 'gemini-4-carbon-medium', effort: 'medium' });
  assert.deepEqual(resolvePick(currentPick(picks, 'claude', 'opus')!, 'max'), { model: 'opus', effort: 'max' });
  assert.deepEqual(resolvePick(currentPick(picks, 'claude', '')!, 'low'), { model: '', effort: 'low' });
});

test('only the efforts a model has are offered; a local model has none', () => {
  assert.deepEqual(effortsOf(currentPick(picks, 'agy-gemini', 'gemini-4-neon-high')), ['low', 'high']);
  assert.equal(effortsOf(currentPick(picks, 'claude', 'opus')).length, 5);
  assert.deepEqual(effortsOf(currentPick(picks, 'ollama', 'qwen3:4b')), []);
});

test('the filter finds by model, slug or agent', () => {
  assert.deepEqual(filterPicks(picks, 'neon').map((p) => p.stem), ['gemini-4-neon']);
  assert.deepEqual(filterPicks(picks, 'local qwen').map((p) => p.stem), ['qwen3:4b']);
  assert.equal(filterPicks(picks, ' ').length, picks.length);
});

test('pickerAgents always starts with auto, falls back before groups load, and includes active lane', () => {
  assert.equal(pickerAgents(null, 'auto')[0], 'auto');
  assert.ok(pickerAgents(null, 'auto').includes('codex'));
  assert.ok(pickerAgents(GROUPS, 'claude').includes('codex'));
  assert.ok(pickerAgents(GROUPS, 'agy-cheap').includes('agy-cheap'));
});

test('picksForAgent scopes models to the selected agent and returns empty for auto', () => {
  assert.deepEqual(picksForAgent(picks, 'auto'), []);
  assert.deepEqual(picksForAgent(picks, 'claude').map((p) => p.label), ['Default', 'Claude Opus']);
});

test('switchAgentSetup clears incompatible models and clamps effort for codex', () => {
  assert.deepEqual(switchAgentSetup('auto', 'claude', 'opus', 'high'), {
    agent: 'auto',
    model: '',
    effort: 'high',
  });
  assert.deepEqual(switchAgentSetup('codex', 'claude', 'opus', 'max'), {
    agent: 'codex',
    model: '',
    effort: 'xhigh',
  });
  assert.deepEqual(switchAgentSetup('claude', 'claude', 'opus', 'high'), {
    agent: 'claude',
    model: 'opus',
    effort: 'high',
  });
  assert.deepEqual(effortsForAgent('codex'), ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(effortsForAgent('ollama'), []);
});

test('Codex custom slugs ending in an effort word remain exact model names', () => {
  const models = modelPicks([{agent: 'codex', models: [{slug: 'custom-high', label: 'Custom High'}]}]);
  const pick = currentPick(models, 'codex', 'custom-high')!;
  assert.equal(pick.stem, 'custom-high');
  assert.equal(resolvePick(pick, 'low').model, 'custom-high');
});
