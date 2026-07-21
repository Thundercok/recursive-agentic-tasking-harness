import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSanitizedDebugEnv } from './debugTerminalPtyRoutes.ts';

// The debug terminal's shell got none of the user's rat settings (RAT_ORDER, RAT_CHAT_CAP, ...) that the
// desk was started with, so `rat` there routed and capped differently from the desk itself.
test('the debug terminal keeps rat settings but still drops anything that looks like a secret', () => {
  const clean = buildSanitizedDebugEnv({
    PATH: '/usr/bin',
    RAT_ORDER: 'ollama,claude',
    RAT_TURN_TOKEN_CAP: '40000',
    WAKEUP_LOCAL_MODEL: 'qwen3:4b',
    RAT_SOME_API_KEY: 'k',
    RAT_HUB_TOKEN: 't',
    RAT_DB_PASSWORD: 'p',
    RAT_CLIENT_SECRET: 's',
  });
  assert.equal(clean.RAT_ORDER, 'ollama,claude');
  assert.equal(clean.RAT_TURN_TOKEN_CAP, '40000');
  assert.equal(clean.WAKEUP_LOCAL_MODEL, 'qwen3:4b');
  for (const k of ['RAT_SOME_API_KEY', 'RAT_HUB_TOKEN', 'RAT_DB_PASSWORD', 'RAT_CLIENT_SECRET']) assert.equal(clean[k], undefined, k);
});
