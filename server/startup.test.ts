import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { parsePort } from './env.ts';
import { listenOrExplain } from '../server.ts';
import express from 'express';

// Express 5 hands a listen error to the callback; the start-up callback ignored it, printed
// "listening on ..." and the process then exited 0 with nothing running.
test('a port that is already taken fails start-up with a message that says so', async (t) => {
  const blocker = net.createServer();
  await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', () => r()));
  t.after(() => new Promise<void>((r) => blocker.close(() => r())));
  const { port } = blocker.address() as AddressInfo;

  await assert.rejects(
    listenOrExplain(express(), port, '127.0.0.1'),
    (err: Error) => {
      assert.match(err.message, new RegExp(`port ${port} .*already in use`, 'i'));
      assert.match(err.message, /PORT=/);
      return true;
    }
  );
});

test('a free port starts', async () => {
  const server = await listenOrExplain(express(), 0, '127.0.0.1');
  assert.ok((server.address() as AddressInfo).port > 0);
  await new Promise<void>((r) => server.close(() => r()));
});

test('PORT that is not a port number is refused with the value in the message', () => {
  assert.equal(parsePort(undefined), 3000);
  assert.equal(parsePort(''), 3000);
  assert.equal(parsePort(' 8080 '), 8080);
  assert.equal(parsePort('0'), 0);
  for (const bad of ['abc', '99999', '-1', '30.5', '3000abc']) {
    assert.throws(() => parsePort(bad), (err: Error) => {
      assert.match(err.message, new RegExp(`PORT="${bad.replace('.', '\\.')}"`));
      assert.match(err.message, /0 and 65535|1-65535|between/i);
      return true;
    });
  }
});
