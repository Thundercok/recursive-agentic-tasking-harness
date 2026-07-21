import test from 'node:test';
import assert from 'node:assert/strict';
import { prepaidBalanceEnvProblem } from './localStore.ts';

// RAT_PREPAID_BALANCE_TOKENS=1M, =5000 or =abc was replaced by 250000 without a word.
test('a RAT_PREPAID_BALANCE_TOKENS the meter cannot use is reported', () => {
  assert.match(prepaidBalanceEnvProblem({ RAT_PREPAID_BALANCE_TOKENS: '1M' }) ?? '', /RAT_PREPAID_BALANCE_TOKENS="1M".*250000/);
  assert.match(prepaidBalanceEnvProblem({ RAT_PREPAID_BALANCE_TOKENS: '5000' }) ?? '', /10000/);
  assert.equal(prepaidBalanceEnvProblem({ RAT_PREPAID_BALANCE_TOKENS: '2000000' }), null);
  assert.equal(prepaidBalanceEnvProblem({}), null);
});
