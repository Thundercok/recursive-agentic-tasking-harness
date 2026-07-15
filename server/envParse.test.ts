import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDotEnvFiles, parseDotEnv } from './env.ts';

test('.env lines read the way rat/envfile.py reads them', () => {
  const vals = parseDotEnv(
    [
      'export RAT_T_EXPORTED=1',
      'RAT_T_COMMENT=abc123 # my key',
      `RAT_T_ESC="it's \\"q\\""`,
      "RAT_T_SINGLE='pa$$word # not a comment'",
      'RAT_T_HASH=abc#def',
      'RAT_T_DUP=old',
      'RAT_T_DUP=new',
      '# RAT_T_OFF=1',
      'not a line',
    ].join('\n'),
  );
  assert.equal(vals.get('RAT_T_EXPORTED'), '1');
  assert.equal(vals.has('export RAT_T_EXPORTED'), false);
  assert.equal(vals.get('RAT_T_COMMENT'), 'abc123');
  assert.equal(vals.get('RAT_T_ESC'), `it's "q"`);
  assert.equal(vals.get('RAT_T_SINGLE'), 'pa$$word # not a comment');
  assert.equal(vals.get('RAT_T_HASH'), 'abc#def');
  assert.equal(vals.get('RAT_T_DUP'), 'new', 'the last line of a repeated key wins, as in rat');
  assert.equal(vals.has('RAT_T_OFF'), false);
});

test('.env.local overrides .env, and the host environment overrides both', () => {
  const env: NodeJS.ProcessEnv = { RAT_T_HOST: 'from-host' };
  applyDotEnvFiles(
    [
      'RAT_T_LOCAL=from-dotenv\nRAT_T_ONLY=plain\nRAT_T_HOST=from-file',
      'RAT_T_LOCAL=from-dotenv-local',
    ],
    env,
  );
  assert.equal(env.RAT_T_LOCAL, 'from-dotenv-local');
  assert.equal(env.RAT_T_ONLY, 'plain');
  assert.equal(env.RAT_T_HOST, 'from-host');
});
