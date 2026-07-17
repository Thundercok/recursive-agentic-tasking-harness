import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ToolModulesManager } from '../tools/ToolModulesManager.tsx';
import { DEFAULT_EXTERNAL_TOOLS } from '../tools/registry.ts';

test('each tool on/off switch has an accessible name, not just "switch, on"', () => {
  const html = renderToStaticMarkup(
    createElement(ToolModulesManager, {
      tools: DEFAULT_EXTERNAL_TOOLS,
      enabledIds: ['documents'],
      onToggleTool: () => {},
      onOpenTool: () => {},
    })
  );
  const switches = html.match(/<button[^>]*role="switch"[^>]*>/g) ?? [];
  assert.equal(switches.length, 3);
  for (const sw of switches) assert.match(sw, /aria-label="[^"]+"/);
});
