import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { verifyAnswerAgainstEvidence } from './hybridSearch.ts';

describe('answer verifier numbers', () => {
  const evidence = ['Annual fee: 150 dollars per member, billed yearly'];

  it('"50" is not grounded by "150" in the source', () => {
    assert.equal(verifyAnswerAgainstEvidence('The annual fee is 50 dollars per member', evidence).passed, false);
    assert.equal(verifyAnswerAgainstEvidence('The annual fee is 15 dollars per member', evidence).passed, false);
  });

  it('the right number is still grounded, also when the source writes it inside other text', () => {
    assert.equal(verifyAnswerAgainstEvidence('The annual fee is 150 dollars per member', evidence).passed, true);
    assert.equal(
      verifyAnswerAgainstEvidence('The annual fee is 150 dollars per member', ['Annual fee:150dollars per member billed yearly']).passed,
      true,
    );
  });
});
