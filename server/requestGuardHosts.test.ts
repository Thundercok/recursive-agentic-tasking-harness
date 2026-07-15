import test from 'node:test';
import assert from 'node:assert/strict';
import { guardConfigFromEnv, isAllowedHost } from './requestGuard.ts';

test('an IPv6 HOST is accepted with the brackets a browser sends', () => {
  const cfg = guardConfigFromEnv({ HOST: 'fd00::5' });
  assert.equal(isAllowedHost('[fd00::5]:3000', cfg), true);
  assert.equal(isAllowedHost('[fd00::6]:3000', cfg), false);
});

test('a RAT_ALLOWED_HOSTS entry written with its port or brackets still matches', () => {
  const cfg = guardConfigFromEnv({ RAT_ALLOWED_HOSTS: 'desk.lan:3000, [fd00::7], FD00::8' });
  assert.equal(isAllowedHost('desk.lan:3000', cfg), true);
  assert.equal(isAllowedHost('desk.lan', cfg), true);
  assert.equal(isAllowedHost('[fd00::7]:3000', cfg), true);
  assert.equal(isAllowedHost('[fd00::8]:3000', cfg), true);
  assert.equal(isAllowedHost('other.lan:3000', cfg), false);
});
