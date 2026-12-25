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
