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



