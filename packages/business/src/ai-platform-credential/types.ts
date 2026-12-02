import type {
  AiPlatformAgentProvider,
  AiPlatformRouterProvider,
  PlatformAiCapability,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

/**
 * Why a platform-managed AI provider cannot serve a workspace right now.
 * `notConfigured` also covers the `PLATFORM_AI_PROVIDERS_ENABLED` gate being
 * off; `disabled` is only the admin switching that one provider off.
 */
export const aiPlatformUnavailableReasons = z.enum([
  "notConfigured",
  "disabled",
  "workspaceDeleting",
  "credentialUnreadable",
])
export type AiPlatformUnavailableReason = z.infer<
  typeof aiPlatformUnavailableReasons
>

/**
 * Every reason the per-request admission can refuse a platform-key call:
 * the display reasons plus two that only exist at run time. Kept separate so
 * `aiPlatformUnavailableReasons` (public schema, translated everywhere) does
 * not change.
 */
export const aiPlatformAdmissionReasons = z.enum([
  ...aiPlatformUnavailableReasons.options,
  "modelNotEnabled",
  "quotaExceeded",
])
export type AiPlatformAdmissionReason = z.infer<
  typeof aiPlatformAdmissionReasons
>

/** One enabled (model, capability) of the credential serving a workspace. */
export type AiPlatformAvailableModel = {
  model: string
  capability: PlatformAiCapability
  deductionMessages: number
}

/**
 * Display projection — never carries a key. `models` is the enabled policy of
 * the credential that serves the workspace (`[]` when unavailable or when no
 * model is enabled); never a fallback to another credential's policy.
 */
export type AiPlatformAvailability<P extends string = AiPlatformAgentProvider> =
  {
    provider: P
    available: boolean
    reason?: AiPlatformUnavailableReason
    models: AiPlatformAvailableModel[]
    /**
     * Whether this workspace's integration of the provider runs on the
     * platform key (only then do `models` restrict its pickers). Always
     * `false` for AI Router providers (chosen per connection).
     */
    usesPlatformKey: boolean
  }

/**
 * Which `PlatformAiCredential` row a grant came from: `"owner"` is the row of
 * the tenant owner (a reseller) or of the workspace owner; `"platform"` is the
 * ChatbotX key (`userId IS NULL`), reachable only from root-tenant workspaces.
 */
export type PlatformCredentialScope = "owner" | "platform"

/**
 * Non-secret handoff fields every grant carries so billing can load the
 * credential's policy and pick the surcharge mode without resolving the
 * workspace or tenant again.
 * - `ownerId` is the workspace owner (quota) — never swap it for
 *   `credentialOwnerId`, or a reseller's pool pays for a sub-account's calls.
 * - `credentialOwnerId` is the user whose row is used when `credentialScope`
 *   is `"owner"`.
 * - `isTenantWorkspace` is `workspace.tenantId !== ROOT_TENANT_ID`.
 */
type PlatformGrantCredential = {
  readonly credentialScope: PlatformCredentialScope
  readonly credentialId: string
  readonly credentialOwnerId: string
  readonly isTenantWorkspace: boolean
}

/**
 * In-memory permission to call one provider with the platform key for one
 * workspace. Never serialized, cached or logged. `credentialKind` maps to the
 * DB `kind`; `admissionKind` is only for the admission hook (billing later
 * charges LLM calls by token and router calls per evaluation).
 */
export type PlatformLlmGrant = PlatformGrantCredential & {
  readonly credentialKind: "agent"
  readonly admissionKind: "llm"
  readonly workspaceId: string
  readonly ownerId: string
  readonly provider: AiPlatformAgentProvider
  readonly apiKey: string
}

export type PlatformRouterGrant = PlatformGrantCredential & {
  readonly credentialKind: "router"
  readonly admissionKind: "router"
  readonly workspaceId: string
  readonly ownerId: string
  readonly providerKind: AiPlatformRouterProvider
  readonly apiKey: string
}

export type PlatformAiGrant = PlatformLlmGrant | PlatformRouterGrant

/**
 * The one (model, capability) a platform-key provider instance is built for.
 * Every request that instance sends is admitted — and later charged — as
 * this call; using the instance for another model is a bug.
 */
export type PlatformCallMetadata = {
  readonly model: string
  readonly capability: PlatformAiCapability
}

const GRANT_KEY_PLACEHOLDER = "[redacted]"
// `util.inspect.custom` without importing `node:util`, which must stay out of
// this module (AGENTS.md invariant 25).
const INSPECT_CUSTOM = Symbol.for("nodejs.util.inspect.custom")

/**
 * Freezes a grant and makes its key unprintable: `JSON.stringify` (pino, job
 * payloads), `console.log` and `util.inspect` show `[redacted]` instead. Only
 * a direct `grant.apiKey` read gets the key, which is what the provider
 * factories do. The two hooks are non-enumerable, so a spread, `Object.keys`
 * and `toEqual` see exactly the fields they always did.
 */
export const sealPlatformGrant = <T extends { readonly apiKey: string }>(
  grant: T,
): Readonly<T> => {
  const printable = () => ({ ...grant, apiKey: GRANT_KEY_PLACEHOLDER })
  Object.defineProperty(grant, "toJSON", { value: printable })
  Object.defineProperty(grant, INSPECT_CUSTOM, { value: printable })
  return Object.freeze(grant)
}

/**
 * Thrown by the admission hook right before an HTTP request with a platform
 * key would leave the process. Never retried. Lives here (not in
 * `@chatbotx.io/ai`) because both `packages/ai` (fetch wrapper) and
 * `packages/business` (`postDecision`) throw and catch it, and `business` must
 * not import `ai`.
 */
export class AiPlatformAdmissionError extends Error {
  readonly reason: AiPlatformAdmissionReason
  readonly retryable = false

  constructor(reason: AiPlatformAdmissionReason) {
    super(`Platform AI provider is unavailable (${reason})`)
    this.name = "AiPlatformAdmissionError"
    this.reason = reason
  }
}

export const isAiPlatformAdmissionError = (
  error: unknown,
): error is AiPlatformAdmissionError =>
  error instanceof AiPlatformAdmissionError ||
  (error instanceof Error &&
    error.name === "AiPlatformAdmissionError" &&
    aiPlatformAdmissionReasons.safeParse((error as { reason?: unknown }).reason)
      .success)
