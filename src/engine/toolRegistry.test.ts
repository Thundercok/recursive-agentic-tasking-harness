import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_EXTERNAL_TOOLS,
  ENABLED_TOOLS_STORAGE_KEY,
  getDefaultEnabledToolIds,
  getEnabledToolManifests,
  getEnabledToolSlashHints,
  loadEnabledToolIds,
  matchExternalToolSlashCommand,
  saveEnabledToolIds,
  toggleToolEnabled,
  type ExternalToolManifest,
  type StorageLike,
} from '../tools/registry';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function tool(id: string, defaultEnabled: boolean, cmds: string[]): ExternalToolManifest {
  return {
    id,
    name: id,
    shortLabel: id,
    description: '',
    version: '1',
    category: 'custom',
    defaultEnabled,
    slashCommands: cmds.map((cmd) => ({ cmd, desc: `${cmd} help` })),
    capabilities: [],
  };
}

const TOOLS = [tool('notes', true, ['/note']), tool('translate', false, ['/tr', '/translate'])];

test('no tool ships by default, so nothing is enabled by default', () => {
  assert.deepEqual(DEFAULT_EXTERNAL_TOOLS, []);
  assert.deepEqual(getDefaultEnabledToolIds(), []);
  assert.deepEqual(getDefaultEnabledToolIds(TOOLS), ['notes']);
});

test('loading falls back to the defaults when nothing usable is stored', () => {
  assert.deepEqual(loadEnabledToolIds(createMemoryStorage(), TOOLS), ['notes']);
  assert.deepEqual(loadEnabledToolIds(createMemoryStorage({ [ENABLED_TOOLS_STORAGE_KEY]: '{bad json' }), TOOLS), ['notes']);
  assert.deepEqual(loadEnabledToolIds(createMemoryStorage({ [ENABLED_TOOLS_STORAGE_KEY]: '{"a":1}' }), TOOLS), ['notes']);
  assert.deepEqual(loadEnabledToolIds(null, TOOLS), ['notes']); // no window under node
  const throwing: StorageLike = { getItem: () => { throw new Error('denied'); }, setItem: () => {} };
  assert.deepEqual(loadEnabledToolIds(throwing, TOOLS), ['notes']);
});

test('loading keeps only ids of known tools, and an empty stored list means none', () => {
  const store = createMemoryStorage({ [ENABLED_TOOLS_STORAGE_KEY]: JSON.stringify(['translate', 'gone', 7]) });
  assert.deepEqual(loadEnabledToolIds(store, TOOLS), ['translate']);
  assert.deepEqual(loadEnabledToolIds(createMemoryStorage({ [ENABLED_TOOLS_STORAGE_KEY]: '[]' }), TOOLS), []);
});

test('saving writes each id once and survives a storage that throws', () => {
  const store = createMemoryStorage();
  saveEnabledToolIds(['notes', 'translate', 'notes'], store);
  assert.equal(store.map.get(ENABLED_TOOLS_STORAGE_KEY), '["notes","translate"]');
  assert.deepEqual(loadEnabledToolIds(store, TOOLS), ['notes', 'translate']);
  const full: StorageLike = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
  assert.doesNotThrow(() => saveEnabledToolIds(['notes'], full));
});

test('toggling adds or removes one tool without touching the input', () => {
  const ids = ['notes'];
  assert.deepEqual(toggleToolEnabled(ids, 'translate'), ['notes', 'translate']);
  assert.deepEqual(toggleToolEnabled(ids, 'notes'), []);
  assert.deepEqual(ids, ['notes']);
});

test('enabled manifests and slash hints follow the tool order', () => {
  assert.deepEqual(getEnabledToolManifests(TOOLS, ['translate', 'notes']).map((t) => t.id), ['notes', 'translate']);
  assert.deepEqual(getEnabledToolSlashHints(TOOLS, ['translate']).map((c) => c.cmd), ['/tr', '/translate']);
  assert.deepEqual(getEnabledToolSlashHints(TOOLS, []), []);
});

test('a slash command matches whole, with its argument, and only for an enabled tool', () => {
  assert.deepEqual(matchExternalToolSlashCommand('/note', TOOLS, ['notes']), { toolId: 'notes', command: '/note', arg: '' });
  assert.deepEqual(matchExternalToolSlashCommand('  /NOTE buy milk ', TOOLS, ['notes']), {
    toolId: 'notes', command: '/note', arg: 'buy milk',
  });
  assert.deepEqual(matchExternalToolSlashCommand('/note\tx', TOOLS, ['notes']), { toolId: 'notes', command: '/note', arg: 'x' });
  assert.equal(matchExternalToolSlashCommand('/notes', TOOLS, ['notes']), null); // a longer word is another command
  assert.equal(matchExternalToolSlashCommand('/note x', TOOLS, []), null);
  assert.equal(matchExternalToolSlashCommand('note x', TOOLS, ['notes']), null);
  assert.deepEqual(matchExternalToolSlashCommand('/translate hola', TOOLS, ['translate']), {
    toolId: 'translate', command: '/translate', arg: 'hola',
  });
});
