import assert from 'node:assert/strict';
import test from 'node:test';
import { rejectAllPending, type PendingCommandLike } from '../src/client/pending-commands.js';

test('closing the socket rejects every pending command exactly once', () => {
  const rejected: Error[] = [];
  const cleared: number[] = [];
  const pending = new Map<string, PendingCommandLike>([
    ['one', { timeout: 11, reject: (error) => rejected.push(error) }],
    ['two', { timeout: 22, reject: (error) => rejected.push(error) }],
  ]);
  const reason = new Error('connection lost');

  assert.equal(rejectAllPending(pending, reason, (handle) => cleared.push(handle)), 2);
  assert.equal(pending.size, 0);
  assert.deepEqual(cleared.sort((left, right) => left - right), [11, 22]);
  assert.deepEqual(rejected, [reason, reason], 'both promises settle with the same error');

  // A second close (or a redundant cleanup) must not reject again.
  assert.equal(rejectAllPending(pending, reason, (handle) => cleared.push(handle)), 0);
  assert.equal(rejected.length, 2);
});
