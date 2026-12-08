import { MetaConversionsRequestError } from "@chatbotx.io/business"
import { IDEMPOTENCY_KEY_HEADER } from "@/lib/idempotency/constants"

/**
 * Refuses an `Idempotency-Key` header on a dry run or a test send. Such a call
 * reserves nothing and is never replayed, but the idempotency middleware has
 * already claimed the header's key and would hold a later real send with the same
 * key for 24 hours; the refusal releases the claim. Call it before the per-workspace
 * limit is taken, so a refused call does not use up a turn. A real send passes.
 */
export function assertNoIdempotencyKeyOnCheck(input: {
  headers: Headers
  dryRun?: boolean
  testEventCode?: string
}): void {
  if (!(input.dryRun || input.testEventCode)) {
    return
  }
  if (input.headers.get(IDEMPOTENCY_KEY_HEADER) !== null) {
    throw new MetaConversionsRequestError(
      input.dryRun ? "dryRunNotIdempotent" : "testNotIdempotent",
    )
  }
}
