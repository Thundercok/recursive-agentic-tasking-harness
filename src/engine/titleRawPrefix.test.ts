import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveConversationTitle } from './workspaceStore.ts';

test('a thread started with /raw is titled by its prompt, not "/raw …"', () => {
  assert.equal(deriveConversationTitle('/raw explain the parser bug'), 'explain the parser bug');
  assert.equal(deriveConversationTitle('/rawhide is a distro'), '/rawhide is a distro');
});
