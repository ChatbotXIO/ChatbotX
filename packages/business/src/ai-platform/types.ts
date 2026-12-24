import type {
  PlatformAiCapability,
  PlatformAiDefaultModels,
  PlatformAiModels,
  PlatformAiProvider,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

// Client-safe: nothing here reads a database or a secret.

export {
  type PlatformAiCapability,
  platformAiCapabilities,
} from "@chatbotx.io/database/partials"

/**
 * One model an owner offers for a provider, as the runtime and the admin
 * screen read it. Projected from `PlatformAiModel` without cost or owner data.
 */
export type PlatformAiCatalogEntry = {
  provider: PlatformAiProvider
  /** Stable id: what flow steps, usage and prices refer to. */
  model: string
  name: string
  /** The key sent to the provider's API. */
  providerModel: string
  capabilities: PlatformAiCapability[]
  suggestedDefaultFor: PlatformAiCapability[]
  position: number
  /** `YYYY-MM-DD`, when the provider retires the model. */
  retiresAt: string | null
}

/**
 * The models an owner offers per provider and capability, in default order
 * (the first enabled model is the default). Built from the owner's
 * `PlatformAiCatalogEntry` values by `catalogFromEntries`.
 */
export type PlatformAiCatalog = Record<
  PlatformAiProvider,
  Partial<Record<PlatformAiCapability, readonly string[]>>
>

/**
 * Whose AI Platform configuration a call manages. Always resolved on the
 * server (from the session), never taken from client input.
 * - `platform`: ChatbotX's own keys (`PlatformAiProvider.userId` NULL) and
 *   the root tenant's markup.
 * - `reseller`: the white-label owner's keys and their tenant's markup.
 */
export type AiPlatformScope =
  | { kind: "platform" }
  | { kind: "reseller"; userId: string; tenantId: string }

export const aiPlatformErrorReasons = z.enum([
  "notConfigured",
  "disabled",
  "workspaceDisabled",
  "credentialUnreadable",
  "creditsExhausted",
  "platformBusy",
  "callReplayed",
  "requestTooLarge",
  "capabilityUnavailable",
  "modelNotInCatalog",
  "modelInUse",
  "noChatModel",
  "keyNotFound",
  "configurationChanged",
  "tenantNotFound",
])
export type AiPlatformErrorReason = z.infer<typeof aiPlatformErrorReasons>

/**
 * The workspace-facing sentence for each refusal. It is what an AI step writes
 * to the Error Log (`detail` is the error's message), so it is stable, names
 * no key, no cost price and no markup, and the `reason` code next to it is
 * what UI surfaces translate (`aiPlatform.errors.*`).
 */
export const aiPlatformErrorMessages: Record<AiPlatformErrorReason, string> = {
  notConfigured: "AI Platform is not set up for this workspace.",
  disabled: "AI Platform is turned off by the administrator.",
  workspaceDisabled: "AI Platform is turned off for this workspace.",
  credentialUnreadable:
    "AI Platform is temporarily unavailable. Please contact support.",
  callReplayed: "This AI request has already been processed.",
  platformBusy: "AI Platform is busy. Please try again shortly.",
  requestTooLarge: "This request exceeds the AI Platform model limits.",
  creditsExhausted:
    "The workspace owner has run out of AI credits. Buy more AI credits to continue.",
  capabilityUnavailable:
    "The AI Platform provider in use does not support this step.",
  modelNotInCatalog: "This AI Platform model is not available.",
  modelInUse: "Turn off this model and clear its defaults before deleting it.",
  noChatModel: "AI Platform has no chat model enabled.",
  configurationChanged:
    "AI Platform configuration changed. Reload and try again.",
  keyNotFound: "AI Platform key not found.",
  tenantNotFound: "AI Platform is not set up for this workspace.",
}

/**
 * A refusal of the AI Platform itself (not of the provider): never retried.
 * `message` is safe to show; it never carries a key or a cost price.
 */
export class AiPlatformError extends Error {
  readonly reason: AiPlatformErrorReason
  readonly retryable = false as const

  constructor(reason: AiPlatformErrorReason, message?: string) {
    super(message ?? aiPlatformErrorMessages[reason])
    this.name = "AiPlatformError"
    this.reason = reason
  }
}

export const isAiPlatformError = (error: unknown): error is AiPlatformError =>
  error instanceof AiPlatformError

/**
 * What charging one AI Platform call needs to know: whose credits, at which
 * markup, which provider and the enabled models with their cost prices. No
 * key: safe to log and to pass around.
 */
export type PlatformAiBilling = {
  workspaceId: string
  keyOwnerId?: string | null
  credentialId?: string
  credentialUpdatedAt?: Date
  /** The workspace owner whose monthly and lifetime AI credits are charged. */
  ownerId: string
  tenantId: string
  provider: PlatformAiProvider
  /** The tenant's markup in basis points (3000 = 30%). */
  markupBps: number
  /**
   * The workspace owner holds the key (a white-label owner's own workspace on
   * their domain): nothing is charged, usage is still recorded.
   */
  free: boolean
  /** The enabled models and their cost prices. */
  models: PlatformAiModels
  /** Name and provider key of every model of the active provider. */
  modelEntries: readonly Pick<
    PlatformAiCatalogEntry,
    "model" | "providerModel"
  >[]
  /** The active provider's models by capability, for resolving a step's model. */
  catalog: PlatformAiCatalog
  /** The admin's chosen default model per capability. */
  defaultModels: PlatformAiDefaultModels
}

/**
 * A resolved AI Platform grant: billing facts plus the plaintext key. Built
 * by `resolvePlatformGrant` once per run and kept in memory only; `apiKey` is
 * non-enumerable, so a grant that reaches a log, a cache or `JSON.stringify`
 * never carries it.
 */
export type PlatformAiGrant = Readonly<PlatformAiBilling> & {
  readonly apiKey: string
}
