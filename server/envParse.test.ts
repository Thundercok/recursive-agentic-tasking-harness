import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDotEnvFiles, parseDotEnv } from './env.ts';

test('.env lines read the way rat/envfile.py reads them', () => {
  const vals = parseDotEnv(
    [
      'export ENVTEST_EXPORTED=1',
      'ENVTEST_COMMENT=abc123 # my key',
      `ENVTEST_ESC="it's \\"q\\""`,
      "ENVTEST_SINGLE='pa$$word # not a comment'",
      'ENVTEST_HASH=abc#def',
      'ENVTEST_DUP=old',
      'ENVTEST_DUP=new',
      '# ENVTEST_OFF=1',
      'not a line',
    ].join('\n'),
  );
  assert.equal(vals.get('ENVTEST_EXPORTED'), '1');
  assert.equal(vals.has('export ENVTEST_EXPORTED'), false);
  assert.equal(vals.get('ENVTEST_COMMENT'), 'abc123');
  assert.equal(vals.get('ENVTEST_ESC'), `it's "q"`);
  assert.equal(vals.get('ENVTEST_SINGLE'), 'pa$$word # not a comment');
  assert.equal(vals.get('ENVTEST_HASH'), 'abc#def');
  assert.equal(vals.get('ENVTEST_DUP'), 'new', 'the last line of a repeated key wins, as in rat');
  assert.equal(vals.has('ENVTEST_OFF'), false);
});

test('.env.local overrides .env, and the host environment overrides both', () => {
  const env: NodeJS.ProcessEnv = { ENVTEST_HOST: 'from-host' };
  applyDotEnvFiles(
    [
      'ENVTEST_LOCAL=from-dotenv\nENVTEST_ONLY=plain\nENVTEST_HOST=from-file',
      'ENVTEST_LOCAL=from-dotenv-local',
    ],
    env,
  );
  assert.equal(env.ENVTEST_LOCAL, 'from-dotenv-local');
  assert.equal(env.ENVTEST_ONLY, 'plain');
  assert.equal(env.ENVTEST_HOST, 'from-host');
});
