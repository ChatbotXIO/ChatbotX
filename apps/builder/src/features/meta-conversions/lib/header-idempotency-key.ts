import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { IDEMPOTENCY_KEY_HEADER } from "@/lib/idempotency/constants"

const HEADER_KEY_NAMESPACE = "header:"

type HeaderIdempotencyScope = {
  headers: Headers
  /** The credential the generic idempotency middleware scopes its keys to. */
  apiCredentialId: string | undefined
}

/**
 * A durable event key from the generic `Idempotency-Key` header. The middleware's
 * Redis record expires after 5 minutes in flight and is skipped when Redis is down,
 * so a retry after a crash would send a second event (Meta does not de-duplicate);
 * the event ledger's source key is the layer that survives both. Scoped to the same
 * credential the middleware uses, so two tokens sending the same header value never
 * share an event. Undefined when there is no usable header or credential.
 */
export const headerIdempotencyKey = async ({
  headers,
  apiCredentialId,
}: HeaderIdempotencyScope): Promise<string | undefined> => {
  const header = headers.get(IDEMPOTENCY_KEY_HEADER)?.trim()
  if (!(header && apiCredentialId)) {
    return
  }
  const digest = await sha256Hex(`${apiCredentialId}:${header}`)
  return `${HEADER_KEY_NAMESPACE}${digest}`
}
