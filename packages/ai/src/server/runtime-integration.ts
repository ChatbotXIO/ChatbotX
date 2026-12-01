import {
  aiPlatformCredentialService,
  logProviderError,
} from "@chatbotx.io/business"
import {
  AiPlatformAdmissionError,
  type AiPlatformUnavailableReason,
  type PlatformLlmGrant,
} from "@chatbotx.io/business/ai-platform-credential"
import { aiPlatformAgentProviders } from "@chatbotx.io/database/partials"
import { isPlatformManagedAuth, secretTextAuthSchema } from "@chatbotx.io/sdk"
import { logger } from "../logger"
import {
  type AIIntegrationLookup,
  type AIIntegrationRow,
  getCachedAIIntegration,
} from "./internal/integration-store"

export type { AIIntegrationRow } from "./internal/integration-store"

export type AICredentialSource = "workspace" | "platform"

/**
 * An AI integration as the runtime may use it. Only
 * `findRuntimeAIIntegration` builds one, so every model factory taking this
 * type is reachable only through the runtime boundary. The platform grant
 * lives in memory only: never cached, serialized or logged.
 */
export type RuntimeAIIntegration = AIIntegrationRow &
  (
    | { credentialSource: "workspace" }
    | { credentialSource: "platform"; platformGrant: PlatformLlmGrant }
  )

/** Display projection — no `auth`, so no key of either kind. */
export type AIIntegrationDisplay = Omit<AIIntegrationRow, "auth"> & {
  credentialSource: AICredentialSource
  /** The workspace stored its own key (`secretText`). */
  hasOwnKey: boolean
}

export type RuntimeAIIntegrationResolution =
  | { status: "missing" }
  | { status: "unavailable"; reason: AiPlatformUnavailableReason }
  | { status: "ok"; integration: RuntimeAIIntegration }

/**
 * The runtime boundary, keeping "no row" apart from "platform key
 * unavailable" for callers that must not fall back to another provider
 * (embeddings). A platform-managed row is resolved into a fresh grant on every
 * call; an unavailable one writes an Error Log row with the reason.
 */
export async function resolveRuntimeAIIntegration(
  props: AIIntegrationLookup,
): Promise<RuntimeAIIntegrationResolution> {
  const row = await getCachedAIIntegration(props)
  if (!row) {
    return { status: "missing" }
  }
  if (!isPlatformManagedAuth(row.auth)) {
    return {
      status: "ok",
      integration: { ...row, credentialSource: "workspace" },
    }
  }

  const provider = aiPlatformAgentProviders.safeParse(props.provider)
  const resolved = provider.success
    ? await aiPlatformCredentialService.resolvePlatformLlmGrant({
        workspaceId: props.workspaceId,
        provider: provider.data,
      })
    : ({ ok: false, reason: "notConfigured" } as const)
  if (!resolved.ok) {
    logger.warn(
      {
        workspaceId: props.workspaceId,
        provider: props.provider,
        reason: resolved.reason,
        credentialSource: "platform",
      },
      "Platform AI provider unavailable",
    )
    if (provider.success) {
      await logProviderError({
        provider: provider.data,
        workspaceId: props.workspaceId,
        error: new AiPlatformAdmissionError(resolved.reason),
      }).catch(() => undefined)
    }
    return { status: "unavailable", reason: resolved.reason }
  }
  return {
    status: "ok",
    integration: {
      ...row,
      credentialSource: "platform",
      platformGrant: resolved.grant,
    },
  }
}

/**
 * The single runtime boundary for AI integrations (`aiIntegrationService.findBy`).
 * `null` means "provider not available": no row, or a platform key that is
 * unavailable right now.
 */
export async function findRuntimeAIIntegration(
  props: AIIntegrationLookup,
): Promise<RuntimeAIIntegration | null> {
  const resolution = await resolveRuntimeAIIntegration(props)
  return resolution.status === "ok" ? resolution.integration : null
}

const toDisplay = (row: AIIntegrationRow): AIIntegrationDisplay => {
  const { auth, ...rest } = row
  return {
    ...rest,
    credentialSource: isPlatformManagedAuth(auth) ? "platform" : "workspace",
    hasOwnKey: secretTextAuthSchema.safeParse(auth).success,
  }
}

/** Read-only, key-free view for UI and listings. Never resolves a grant. */
export async function findAIIntegrationForDisplay(
  props: AIIntegrationLookup,
): Promise<AIIntegrationDisplay | null> {
  const row = await getCachedAIIntegration(props)
  return row ? toDisplay(row) : null
}

export async function listAIIntegrationsForDisplay(props: {
  workspaceId: string
  providers: readonly string[]
}): Promise<Map<string, AIIntegrationDisplay>> {
  const entries = await Promise.all(
    props.providers.map(
      async (provider) =>
        [
          provider,
          await findAIIntegrationForDisplay({
            workspaceId: props.workspaceId,
            provider,
          }),
        ] as const,
    ),
  )
  return new Map(
    entries.filter(
      (entry): entry is readonly [string, AIIntegrationDisplay] =>
        entry[1] !== null,
    ),
  )
}
