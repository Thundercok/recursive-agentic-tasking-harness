import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readLook } from './look';

describe('the look', () => {
  it('is the map unless paper was chosen', () => {
    assert.equal(readLook(null), 'map');
    assert.equal(readLook({ getItem: () => 'paper' }), 'paper');
    assert.equal(readLook({ getItem: () => { throw new Error('blocked'); } }), 'map');
  });
});
