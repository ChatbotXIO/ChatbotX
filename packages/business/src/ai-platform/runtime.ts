import { platformAiProviders } from "@chatbotx.io/database/partials"
import { tenantService } from "../enterprise/tenant/service"
import { logger } from "../logger"
import { workspaceService } from "../workspace/service"
import {
  aiPlatformCredentialService,
  parseCredentialDefaults,
  usableCredentialModels,
} from "./credential-service"
import { resolveAiPlatformKeyOwner } from "./key-owner"
import { aiPlatformModelService } from "./model-service"
import type { PlatformAiBilling, PlatformAiGrant } from "./types"

// Server-only (`@chatbotx.io/business/ai-platform/runtime`): decrypts the
// AI Platform key. Never re-exported from `./index` (router graph, invariant
// 25); the AI model factory in `packages/ai` and the worker import it.

export * from "./catalog"
export { aiPlatformCreditService } from "./credit-service"
export * from "./pricing"
export * from "./types"
export { aiPlatformUsageService } from "./usage-service"

/** Why a workspace cannot run on the AI Platform right now. */
export type PlatformGrantRefusal =
  | "notConfigured"
  | "disabled"
  | "workspaceDisabled"
  | "credentialUnreadable"

export type ResolvePlatformGrantResult =
  | { ok: true; grant: PlatformAiGrant }
  | { ok: false; reason: PlatformGrantRefusal }

/**
 * A grant whose `apiKey` is non-enumerable: `JSON.stringify`, spreading, a
 * pino log or a cache write of the grant never carries the key. Frozen.
 */
export const sealPlatformGrant = (
  billing: PlatformAiBilling,
  apiKey: string,
): PlatformAiGrant => {
  const grant = { ...billing }
  Object.defineProperty(grant, "apiKey", {
    value: apiKey,
    enumerable: false,
    writable: false,
    configurable: false,
  })
  return Object.freeze(grant) as PlatformAiGrant
}

/**
 * Resolves the AI Platform grant of a workspace for one run: the key of the
 * workspace's tenant (ChatbotX's on the root tenant, the reseller's on a
 * reseller tenant, never falling back to ChatbotX's), its enabled models and
 * cost prices, the tenant's markup, and whether the run is free (the
 * workspace owner holds the key).
 *
 * Reads only cached rows (workspace, tenant, the credential row with the key
 * still encrypted) and decrypts in this process on every call: the plaintext
 * key lives in the returned grant only, never in a cache. Refusals:
 * - `workspaceDisabled`: the workspace turned the AI Platform off;
 * - `notConfigured`: the tenant has no key owner or no active provider;
 * - `disabled`: the active provider has no enabled model (nothing can run);
 * - `credentialUnreadable`: the stored key does not decrypt (logged).
 */
export const resolvePlatformGrant = async (
  workspaceId: string,
): Promise<ResolvePlatformGrantResult> => {
  const workspace = await workspaceService.findById({ id: workspaceId })
  if (!workspace.aiPlatformEnabled) {
    return { ok: false, reason: "workspaceDisabled" }
  }

  const owner = await resolveAiPlatformKeyOwner(workspace.tenantId)
  if (!owner.ok) {
    return { ok: false, reason: "notConfigured" }
  }

  const [row, tenant, entries] = await Promise.all([
    aiPlatformCredentialService.findActiveRowForOwner(owner.userId),
    tenantService.findById(workspace.tenantId),
    aiPlatformModelService.entriesForOwner(owner.userId),
  ])
  const provider = platformAiProviders.safeParse(row?.provider)
  if (!(row && tenant && provider.success)) {
    return { ok: false, reason: "notConfigured" }
  }

  if (!row.secret) {
    return { ok: false, reason: "notConfigured" }
  }
  const models = usableCredentialModels(
    row,
    entries,
    owner.userId !== null && workspace.ownerId === owner.userId,
  )
  const providerEntries = entries.filter(
    (entry) => entry.provider === provider.data,
  )
  if (models.length === 0) {
    return { ok: false, reason: "disabled" }
  }

  let apiKey: string
  try {
    ;({ apiKey } = await aiPlatformCredentialService.decryptSecret(row))
  } catch (err) {
    logger.error(
      {
        err,
        action: "aiPlatform.resolveGrant",
        reason: "credentialUnreadable",
        workspaceId,
        tenantId: workspace.tenantId,
        provider: provider.data,
      },
      "AI Platform key could not be decrypted",
    )
    return { ok: false, reason: "credentialUnreadable" }
  }

  return {
    ok: true,
    grant: sealPlatformGrant(
      {
        workspaceId,
        ownerId: workspace.ownerId,
        tenantId: workspace.tenantId,
        provider: provider.data,
        markupBps: tenant.aiCreditMarkupBps,
        // Root keys have no user owner, so a root workspace is never free.
        free: owner.userId !== null && workspace.ownerId === owner.userId,
        models,
        modelEntries: providerEntries.map(({ model, providerModel }) => ({
          model,
          providerModel,
        })),
        catalog: await aiPlatformModelService.getCatalog(owner.userId),
        defaultModels: parseCredentialDefaults(row),
      },
      apiKey,
    ),
  }
}
