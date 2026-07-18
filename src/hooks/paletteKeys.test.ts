import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandPalette } from '../components/CommandPalette.tsx';
import { paletteKeyIntent } from '../engine/commandPalette.ts';
import { createDefaultSnapshot } from '../engine/workspaceStore.ts';

test('Enter or Esc that confirms a Vietnamese IME word does not run or close the palette', () => {
  assert.equal(paletteKeyIntent({ key: 'Enter', isComposing: true }), null);
  assert.equal(paletteKeyIntent({ key: 'Enter', keyCode: 229 }), null);
  assert.equal(paletteKeyIntent({ key: 'Escape', isComposing: true }), null);
  assert.equal(paletteKeyIntent({ key: 'Enter' }), 'run');
  assert.equal(paletteKeyIntent({ key: 'Escape' }), 'close');
  assert.equal(paletteKeyIntent({ key: 'ArrowDown' }), 'next');
  assert.equal(paletteKeyIntent({ key: 'ArrowUp' }), 'prev');
  assert.equal(paletteKeyIntent({ key: 'a' }), null);
});

test('the palette search box tells a screen reader which result is highlighted', () => {
  const snap = createDefaultSnapshot('2026-12-05T00:00:00Z');
  const html = renderToStaticMarkup(
    createElement(CommandPalette, {
      open: true,
      initialScope: 'all',
      onClose: () => {},
      onExecute: () => {},
      projects: snap.projects,
      activeProjectId: snap.activeProjectId,
      conversations: snap.conversations,
      activeConversationId: snap.activeConversationId,
      pinnedLane: 'auto',
      status: null,
      raceMode: false,
      raceLanes: ['agy-claude', 'ollama'],
      sheetOpen: false,
      theme: 'light',
      docCount: 0,
      noteCount: 0,
    } as never)
  );
  const input = html.match(/<input[^>]*data-testid="command-palette-input"[^>]*>/)?.[0] ?? '';
  assert.match(input, /role="combobox"/);
  assert.match(input, /aria-controls="[^"]+"/);
  const active = input.match(/aria-activedescendant="([^"]+)"/)?.[1];
  assert.ok(active, 'input names the highlighted option');
  assert.match(html, new RegExp(`id="${active}"[^>]*role="option"[^>]*aria-selected="true"|role="option"[^>]*aria-selected="true"[^>]*id="${active}"`));
});
