import { timingSafeEqual } from 'node:crypto';

/** Constant-time comparison for secrets of arbitrary length. */
export function constantTimeEqual(actual: string, expected: string): boolean {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}
