/**
 * The timer handle is stored opaquely so this helper stays independent from a
 * browser or Node timer implementation and can be unit-tested directly.
 */
export interface PendingCommandLike {
  timeout: number;
  reject: (reason: Error) => void;
}

/**
 * Settles every command whose result can no longer arrive (the socket closed or
 * a session ended) and clears the registry. Leaving them pending would keep
 * their promises alive until the eight-second timeout and would let optimistic
 * state survive a reconnect.
 *
 * Returns the number of rejected commands. Calling it again on the emptied
 * registry is a no-op, so each command settles exactly once.
 */
export function rejectAllPending<T extends PendingCommandLike>(
  pending: Map<string, T>,
  reason: Error,
  clearTimeoutFn: (handle: number) => void,
): number {
  let rejected = 0;
  for (const entry of pending.values()) {
    clearTimeoutFn(entry.timeout);
    entry.reject(reason);
    rejected += 1;
  }
  pending.clear();
  return rejected;
}
