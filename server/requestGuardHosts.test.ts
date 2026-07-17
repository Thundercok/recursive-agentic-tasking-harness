import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRequest, guardConfigFromEnv, isAllowedHost } from './requestGuard.ts';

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

// The refusal said "Open the Web Desk at http://localhost:<port>" with a literal <port>, and the
// cross-origin one gave no hint which origin and host clashed (the usual cause: a proxy that rewrites Host).
test('refusal messages name the real port, the refused host and the clashing origin', () => {
  const cfg = guardConfigFromEnv({});
  const hostMsg = checkRequest('GET', { host: 'desk.lan:3917' }, cfg, { port: 3917 });
  assert.ok(hostMsg);
  assert.doesNotMatch(hostMsg, /<port>/);
  assert.match(hostMsg, /http:\/\/localhost:3917/);
  assert.match(hostMsg, /desk\.lan/);
  assert.match(hostMsg, /RAT_ALLOWED_HOSTS=desk\.lan/);

  const originMsg = checkRequest('POST', { host: 'localhost:3917', origin: 'http://localhost:5173' }, cfg, { port: 3917 });
  assert.ok(originMsg);
  assert.match(originMsg, /http:\/\/localhost:5173/);
  assert.match(originMsg, /localhost:3917/);
});
