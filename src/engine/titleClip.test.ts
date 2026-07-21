import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultSnapshot, createProject, renameConversation } from './workspaceStore.ts';

const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

test('renaming a thread to a long title ending in an emoji does not leave half an emoji', () => {
  const s = createDefaultSnapshot();
  const title = renameConversation(s, s.activeConversationId, `${'a'.repeat(79)}😀 more`).conversations[0].title;
  assert.ok(!loneSurrogate.test(title), JSON.stringify(title));
  assert.equal(Array.from(title).length, 80);
});

test('a long project name with emoji is cut on a whole character', () => {
  const next = createProject(createDefaultSnapshot(), `${'b'.repeat(63)}🚀🚀`);
  assert.ok(!loneSurrogate.test(next.projects[0].name));
  assert.equal(Array.from(next.projects[0].name).length, 64);
});
