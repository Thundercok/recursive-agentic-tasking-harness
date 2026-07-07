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
  type StorageLike,
} from '../tools/registry';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

test('loadEnabledToolIds defaults to all defaultEnabled tools and sanitizes invalid stored IDs', () => {
  const emptyStore = createMemoryStorage();
  assert.deepEqual(loadEnabledToolIds(emptyStore), getDefaultEnabledToolIds());

  const dirtyStore = createMemoryStorage({
    [ENABLED_TOOLS_STORAGE_KEY]: JSON.stringify(['documents', 'unknown-tool', 42, 'notes']),
  });
  assert.deepEqual(loadEnabledToolIds(dirtyStore), ['documents', 'notes']);

  const brokenStore = createMemoryStorage({
    [ENABLED_TOOLS_STORAGE_KEY]: '{not-json',
  });
  assert.deepEqual(loadEnabledToolIds(brokenStore), getDefaultEnabledToolIds());
});

test('toggleToolEnabled and saveEnabledToolIds persist clean deduplicated state', () => {
  const store = createMemoryStorage();
  const initial = getDefaultEnabledToolIds();
  const withoutTranslate = toggleToolEnabled(initial, 'translate');
  assert.ok(!withoutTranslate.includes('translate'));
  assert.ok(withoutTranslate.includes('documents'));

  saveEnabledToolIds([...withoutTranslate, 'documents'], store);
  assert.deepEqual(loadEnabledToolIds(store), withoutTranslate);

  const restored = toggleToolEnabled(withoutTranslate, 'translate');
  assert.ok(restored.includes('translate'));
});

test('enabled tool filtering and slash command matching respect disabled external tools', () => {
  const enabledOnlyNotes = ['notes'];
  const manifests = getEnabledToolManifests(DEFAULT_EXTERNAL_TOOLS, enabledOnlyNotes);
  assert.deepEqual(
    manifests.map((m) => m.id),
    ['notes']
  );

  const hints = getEnabledToolSlashHints(DEFAULT_EXTERNAL_TOOLS, enabledOnlyNotes);
  assert.ok(hints.some((h) => h.cmd.trim() === '/notes'));
  assert.ok(!hints.some((h) => h.cmd.trim() === '/docs'));

  // Enabled tool matches with or without arg
  assert.deepEqual(
    matchExternalToolSlashCommand('/note Capture architecture decision', DEFAULT_EXTERNAL_TOOLS, enabledOnlyNotes),
    { toolId: 'notes', command: '/note', arg: 'Capture architecture decision' }
  );
  assert.deepEqual(
    matchExternalToolSlashCommand('/notes', DEFAULT_EXTERNAL_TOOLS, enabledOnlyNotes),
    { toolId: 'notes', command: '/notes', arg: '' }
  );

  // Disabled tools MUST NOT match slash commands
  assert.equal(
    matchExternalToolSlashCommand('/docs search pdf', DEFAULT_EXTERNAL_TOOLS, enabledOnlyNotes),
    null
  );
  assert.equal(
    matchExternalToolSlashCommand('/translate hello', DEFAULT_EXTERNAL_TOOLS, enabledOnlyNotes),
    null
  );

  // Non-slash prompts return null
  assert.equal(
    matchExternalToolSlashCommand('notes about api', DEFAULT_EXTERNAL_TOOLS, enabledOnlyNotes),
    null
  );
});
