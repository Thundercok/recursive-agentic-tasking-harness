import assert from 'node:assert/strict';
import test from 'node:test';
import { currentPick, effortsOf, filterPicks, modelPicks, resolvePick, type AgentModels } from './modelPicks.ts';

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
