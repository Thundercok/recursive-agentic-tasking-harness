import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveComposerShortcuts } from './composerShortcuts';

test('resolveComposerShortcuts adapts to slash commands and slash autocomplete menu', () => {
  const menuCtx = resolveComposerShortcuts({
    value: '/rat',
    isStreaming: false,
    raceMode: false,
    raceLaneCount: 2,
    attachmentCount: 0,
    slashMenuOpen: true,
    selectedSlashTakesArg: false,
  });
  assert.equal(menuCtx.mode, 'slash-menu');
  assert.equal(menuCtx.primaryActionLabel, 'Run command');
  assert.ok(menuCtx.hints.some((h) => h.keys === 'Tab' && h.label === 'complete'));

  const cmdCtx = resolveComposerShortcuts({
    value: '/rat status',
    isStreaming: false,
    raceMode: false,
    raceLaneCount: 2,
    attachmentCount: 0,
    slashMenuOpen: false,
  });
  assert.equal(cmdCtx.mode, 'slash-command');
  assert.equal(cmdCtx.primaryActionLabel, 'Run command');
  assert.equal(cmdCtx.hints[0]?.label, 'run command');
});

test('resolveComposerShortcuts adapts to streaming, race mode, prefixes, and attachments', () => {
  const streamCtx = resolveComposerShortcuts({
    value: '',
    isStreaming: true,
    raceMode: false,
    raceLaneCount: 2,
    attachmentCount: 0,
    slashMenuOpen: false,
  });
  assert.equal(streamCtx.mode, 'streaming');
  assert.equal(streamCtx.primaryShortcut, 'Esc');

  const raceCtx = resolveComposerShortcuts({
    value: 'fix parser edge case',
    isStreaming: false,
    raceMode: true,
    raceLaneCount: 3,
    attachmentCount: 0,
    slashMenuOpen: false,
  });
  assert.equal(raceCtx.mode, 'race');
  assert.equal(raceCtx.primaryActionLabel, 'Run 3-lane race');

  const noteCtx = resolveComposerShortcuts({
    value: 'ghi chú: nhớ kiểm tra benchmark',
    isStreaming: false,
    raceMode: false,
    raceLaneCount: 2,
    attachmentCount: 0,
    slashMenuOpen: false,
  });
  assert.equal(noteCtx.mode, 'note');
  assert.equal(noteCtx.primaryActionLabel, 'Save note');

  const translateCtx = resolveComposerShortcuts({
    value: 'dịch: quiet workspace',
    isStreaming: false,
    raceMode: false,
    raceLaneCount: 2,
    attachmentCount: 0,
    slashMenuOpen: false,
  });
  assert.equal(translateCtx.mode, 'translate');
  assert.equal(translateCtx.primaryActionLabel, 'Translate');

  const fileCtx = resolveComposerShortcuts({
    value: '',
    isStreaming: false,
    raceMode: false,
    raceLaneCount: 2,
    attachmentCount: 2,
    slashMenuOpen: false,
  });
  assert.equal(fileCtx.mode, 'attachments');
  assert.equal(fileCtx.primaryActionLabel, 'Analyze files');

  const idleCtx = resolveComposerShortcuts({
    value: '',
    isStreaming: false,
    raceMode: false,
    raceLaneCount: 2,
    attachmentCount: 0,
    slashMenuOpen: false,
  });
  assert.equal(idleCtx.mode, 'idle');
  assert.ok(idleCtx.hints.some((h) => h.keys === '⇧Tab' && h.label === 'mode'));
  assert.equal(
    idleCtx.hints.some((h) => h.keys === '⌘K'),
    false
  );
});
