import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import { defaultHost } from './env.ts';
import { checkRequest, guardConfigFromEnv, hostName, isAllowedHost, isSameOrigin } from './requestGuard.ts';

const local = guardConfigFromEnv({});

test('host check accepts loopback names and rejects rebinding names', () => {
  assert.equal(hostName('LocalHost:3000'), 'localhost');
  assert.equal(hostName('[::1]:3000'), '[::1]');
  for (const h of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000', 'localhost']) {
    assert.equal(isAllowedHost(h, local), true, h);
  }
  for (const h of ['rebind.attacker.example:3000', '', undefined, '127.0.0.1.attacker.example']) {
    assert.equal(isAllowedHost(h, local), false, String(h));
  }
  assert.equal(isAllowedHost('desk.lan:3000', guardConfigFromEnv({ RAT_ALLOWED_HOSTS: 'desk.lan' })), true);
  assert.equal(isAllowedHost('box:3000', guardConfigFromEnv({ HOST: 'box' })), true);
  assert.equal(isAllowedHost('x.run.app', guardConfigFromEnv({ K_SERVICE: 'rat' })), true);
});

test('cross-origin writes and websocket upgrades are refused, same-origin and origin-less pass', () => {
  const h = { host: '127.0.0.1:3000' };
  assert.equal(isSameOrigin(undefined, h.host), true);
  assert.equal(isSameOrigin('http://127.0.0.1:3000', h.host), true);
  assert.equal(isSameOrigin('http://evil.example', h.host), false);
  assert.equal(isSameOrigin('null', h.host), false);
  assert.equal(checkRequest('POST', { ...h, origin: 'http://evil.example' }, local) !== null, true);
  assert.equal(checkRequest('GET', { ...h, origin: 'http://evil.example' }, local), null);
  assert.equal(checkRequest('GET', { ...h, origin: 'http://evil.example' }, local, { upgrade: true }) !== null, true);
  assert.equal(checkRequest('POST', { ...h, origin: 'http://127.0.0.1:3000' }, local), null);
  assert.equal(checkRequest('POST', h, local), null);
});

test('production on a laptop binds loopback unless HOST or Cloud Run says otherwise', () => {
  assert.equal(defaultHost({ NODE_ENV: 'production' }), '127.0.0.1');
  assert.equal(defaultHost({ NODE_ENV: 'production', HOST: '0.0.0.0' }), '0.0.0.0');
  assert.equal(defaultHost({ K_SERVICE: 'rat' }), '0.0.0.0');
});

function rawRequest(port: number, method: string, path: string, headers: Record<string, string>, body = '') {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: data }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('the app refuses rebinding hosts and cross-site posts before any route runs', async (t) => {
  const prevKService = process.env.K_SERVICE;
  delete process.env.K_SERVICE;
  t.after(() => {
    if (prevKService === undefined) delete process.env.K_SERVICE;
    else process.env.K_SERVICE = prevKService;
  });
  const { app } = await createApp({ apiOnly: true });
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;

  const ok = await rawRequest(port, 'GET', '/api/health', { Host: `127.0.0.1:${port}` });
  assert.equal(ok.status, 200);

  const rebound = await rawRequest(port, 'GET', '/api/health', { Host: `rebind.attacker.example:${port}` });
  assert.equal(rebound.status, 403);

  const patch = JSON.stringify({ patch: 'diff --git a/x b/x\n', apply: true });
  const csrf = await rawRequest(
    port,
    'POST',
    '/api/rat-core/undo',
    { Host: `127.0.0.1:${port}`, Origin: 'http://evil.example', 'Content-Type': 'text/plain' },
    patch
  );
  assert.equal(csrf.status, 403);
  assert.match(csrf.body, /Cross-origin/);
});
