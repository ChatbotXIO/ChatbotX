export type SignaturePolicy = "enforce" | "legacy-unverified"

/**
 * Whether an inbound Meta webhook's signature is verified, one rule for every
 * Meta channel: an integration the account's own app saved without its App
 * Secret (`manualIntegration`) is accepted unverified (and logged, so it stays
 * visible); a platform or reseller credential with no secret is a
 * misconfiguration and is always enforced.
 */
export const resolveSignaturePolicy = (config: {
  clientSecret?: string
  manualIntegration?: boolean
}): SignaturePolicy =>
  !config.clientSecret && config.manualIntegration
    ? "legacy-unverified"
    : "enforce"

/**
 * Whether a credential's stored webhook secret is known to be the provider's.
 * An admin can save a wrong secret, and rejecting on it would lose real
 * messages, so a channel enforces signatures only once a valid one proved it.
 */
export type WebhookSecretProof = {
  /** From a possibly stale cache: only decides whether to write `markProven` again. */
  isProven: boolean
  /** Records that a delivery's signature matched this exact secret. */
  markProven: () => Promise<void>
  /** Reads the stored state. Dropping an event must rely on this, never on `isProven`. */
  isCurrentlyProven: () => Promise<boolean>
}
