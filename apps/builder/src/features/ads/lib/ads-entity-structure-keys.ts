/**
 * The idempotency keys of the delete and the duplicate whose answer has not
 * come back. A dialog that is closed (or loses the answer) while the server is
 * still working must not forget its key: asking again after the network's own
 * 30 seconds would then be a second delete or a second copy. The key lives for
 * the page session; an answer, of any kind, ends it.
 */
const unanswered = new Map<string, string>()

/** The key of this operation: the one an earlier unanswered try made, else a new one. */
export function idempotencyKeyOf(operation: string): string {
  const existing = unanswered.get(operation)
  if (existing) {
    return existing
  }
  const created = globalThis.crypto.randomUUID()
  unanswered.set(operation, created)
  return created
}

/** The answer came: the next try is a new operation. */
export function operationAnswered(operation: string): void {
  unanswered.delete(operation)
}
