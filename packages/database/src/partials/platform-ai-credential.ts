import { z } from "zod"

/**
 * Platform-managed AI provider keys (`PlatformAiCredential`). Separate from
 * `PlatformCredential` on purpose: the encrypted `secret` only ever holds
 * `{ apiKey }`. See `docs/ai-billing/ai-platform-providers.md`.
 */
export const aiPlatformCredentialKinds = z.enum(["agent", "router"])
export type AiPlatformCredentialKind = z.infer<typeof aiPlatformCredentialKinds>

/** AI Agent providers a platform key can serve (`kind = "agent"`). */
export const aiPlatformAgentProviders = z.enum([
  "openai",
  "gemini",
  "claude",
  "deepseek",
  "muse",
])
export type AiPlatformAgentProvider = z.infer<typeof aiPlatformAgentProviders>

/**
 * AI Router (Decision) providers a platform key can serve (`kind = "router"`).
 * `systemOneCompatible` is never one of them: it posts to a user-entered
 * endpoint, which must never receive the platform key.
 */
export const aiPlatformRouterProviders = z.enum(["typesafe"])
export type AiPlatformRouterProvider = z.infer<typeof aiPlatformRouterProviders>

export const aiPlatformCredentialProviders = z.enum([
  ...aiPlatformAgentProviders.options,
  ...aiPlatformRouterProviders.options,
])
export type AiPlatformCredentialProvider = z.infer<
  typeof aiPlatformCredentialProviders
>

/** The only plaintext shape the decrypted `secret` may ever parse to. */
export const platformAiCredentialSecretSchema = z
  .object({ apiKey: z.string().trim().min(1) })
  .strict()
export type PlatformAiCredentialSecret = z.infer<
  typeof platformAiCredentialSecretSchema
>

/**
 * AAD binding of the encrypted `secret` to its owner and slot. Distinct from
 * `credentialAadFor` so a `PlatformCredential` ciphertext can never be
 * replayed into this table (or the other way round).
 */
export const platformAiCredentialAadFor = ({
  userId,
  kind,
  provider,
}: {
  userId: string | null
  kind: AiPlatformCredentialKind
  provider: AiPlatformCredentialProvider
}): string =>
  userId === null
    ? `platform-ai:${kind}:${provider}`
    : `user-ai:${userId}:${kind}:${provider}`

/** Whether `provider` is a valid slot for `kind` (mirrors the DB CHECK). */
export const isValidAiPlatformCredentialPair = (
  kind: AiPlatformCredentialKind,
  provider: AiPlatformCredentialProvider,
): boolean =>
  kind === "agent"
    ? aiPlatformAgentProviders.safeParse(provider).success
    : aiPlatformRouterProviders.safeParse(provider).success
