import {
  type MetaConversionsIntegrationByChannel,
  metaConversionsService,
} from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import {
  exchangeCodeForToken as exchangeInstagramFacebookCode,
  getPageInstagramAccess,
} from "@chatbotx.io/integration-instagram-facebook"
import {
  exchangeCodeForToken as exchangeMessengerCode,
  getUserPages,
} from "@chatbotx.io/integration-messenger"
import { exchangeLongLivedToken } from "@chatbotx.io/integration-messenger/apis/page"
import { mapWithConcurrency } from "@chatbotx.io/utils"
import { bulkConnectIntentStore } from "@/features/meta-conversions/lib/bulk-connect-intent"
import {
  BULK_CONNECT_CONCURRENCY,
  type CapiBatchOutcome,
  type CapiConnectResult,
  type CapiOAuthChannel,
} from "@/features/meta-conversions/lib/capi-connect-result"
import { findCapiCapableIntegration } from "@/features/meta-conversions/lib/find-capi-integration"
import { capiDatasetProvisioner } from "@/features/meta-conversions/lib/provision-capi-dataset"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { logger } from "@/lib/log"
import { consumeOAuthNonce } from "@/lib/oauth-state-nonce"
import {
  capiConnectError,
  type ProviderCredentialConfig,
  storeDedicatedCapiToken,
} from "./callback-meta-capi-store"

/** A settled rejection can be any value; pino serialises `err` (with its stack) only for an Error. */
const asError = (reason: unknown): Error =>
  reason instanceof Error ? reason : new Error(String(reason))

type IntegrationRef = { id: string; workspaceId: string }

type BatchRequest = {
  workspaceId: string
  userId: string
  integrationIds: string[]
  credentialConfig: ProviderCredentialConfig
  callbackUrl: string
  code: string
}

/**
 * One channel's side of a bulk connect. `find` reloads an integration by id AND
 * workspace (`null` when it is gone or cannot have a Conversions API). `open`
 * exchanges the single-use code ONCE and returns the per-integration step; the
 * user token lives only inside that closure: never stored, never logged.
 */
type BatchChannel<TIntegration extends { id: string }> = {
  find: (ref: IntegrationRef) => Promise<TIntegration | null>
  open: (
    request: Omit<BatchRequest, "integrationIds">,
  ) => Promise<(integration: TIntegration) => Promise<CapiConnectResult>>
}

type MessengerIntegration = MetaConversionsIntegrationByChannel["messenger"]
type InstagramIntegration = MetaConversionsIntegrationByChannel["instagram"]

const messengerBatch: BatchChannel<MessengerIntegration> = {
  find: (ref) => findCapiCapableIntegration("messenger", ref),
  open: async ({ credentialConfig, callbackUrl, code, userId }) => {
    const shortLivedUserToken = await exchangeMessengerCode(
      credentialConfig,
      code,
      callbackUrl,
    )
    const userToken = await exchangeLongLivedToken(
      credentialConfig,
      shortLivedUserToken,
    ).catch((err: unknown) => {
      logger.warn(
        { err },
        "Messenger long-lived token exchange failed during CAPI connect, using short-lived token",
      )
      return shortLivedUserToken
    })
    // One Page list serves every integration; each is matched by its stored `pageId`.
    const { pages } = await getUserPages(userToken, credentialConfig.version)

    return async (integration) => {
      const page = pages.find(
        (userPage) =>
          userPage.id === integration.pageId && userPage.access_token,
      )
      if (!page?.access_token) {
        return capiConnectError("pageNotFound")
      }
      return await storeDedicatedCapiToken({
        channel: "messenger",
        integration,
        accessToken: await exchangeLongLivedToken(
          credentialConfig,
          page.access_token,
        ),
        provisionDataset: capiDatasetProvisioner("messenger"),
        capiSettingsUpdatedById: userId,
      })
    }
  },
}

const instagramBatch: BatchChannel<InstagramIntegration> = {
  find: (ref) => findCapiCapableIntegration("instagram", ref),
  open: async ({ credentialConfig, callbackUrl, code, userId }) => {
    const userToken = await exchangeInstagramFacebookCode(
      credentialConfig,
      code,
      callbackUrl,
    )

    // One lookup per account, from its stored Page and matched by its stored `igId`.
    return async (integration) => {
      const page = await getPageInstagramAccess({
        pageId: integration.pageId,
        userAccessToken: userToken,
        version: credentialConfig.version,
      })
      if (page?.igId !== integration.igId) {
        return capiConnectError("accountNotFound")
      }
      return await storeDedicatedCapiToken({
        channel: "instagram",
        integration,
        accessToken: page.pageAccessToken,
        provisionDataset: capiDatasetProvisioner("instagram"),
        capiSettingsUpdatedById: userId,
      })
    }
  },
}

export type BatchIntegrationResult = {
  integrationId: string
  result: CapiConnectResult
  /** A failure is written to the integration only when it still exists and was attributable to this attempt. */
  recordable: boolean
}

/** Reloads every integration, exchanges the code once, then connects each with bounded concurrency. */
async function connectBatch<TIntegration extends { id: string }>(
  batch: BatchChannel<TIntegration>,
  request: BatchRequest,
): Promise<BatchIntegrationResult[]> {
  const { workspaceId, integrationIds } = request
  const lookups = await mapWithConcurrency(
    integrationIds,
    BULK_CONNECT_CONCURRENCY,
    (id) => batch.find({ id, workspaceId }),
  )
  const found: TIntegration[] = []
  const results: BatchIntegrationResult[] = []
  integrationIds.forEach((integrationId, index) => {
    const lookup = lookups[index]
    if (lookup?.status === "fulfilled" && lookup.value) {
      found.push(lookup.value)
      return
    }
    if (lookup?.status === "rejected") {
      // The reload itself failed (a database error), so nothing is known about
      // the integration: it is neither reported as gone nor written to.
      logger.error(
        { err: asError(lookup.reason), workspaceId, integrationId },
        "Meta CAPI bulk connect: reloading an integration failed",
      )
      results.push({
        integrationId,
        result: capiConnectError("failed"),
        recordable: false,
      })
      return
    }
    // Deleted (or never the workspace's) since the confirmation was started.
    results.push({
      integrationId,
      result: capiConnectError("notFound"),
      recordable: false,
    })
  })
  if (found.length === 0) {
    return results
  }

  let connect: Awaited<ReturnType<typeof batch.open>>
  try {
    connect = await batch.open(request)
  } catch (err) {
    logger.error(
      { err, workspaceId },
      "Meta CAPI bulk connect: the code exchange failed",
    )
    return [
      ...results,
      ...found.map((integration) => ({
        integrationId: integration.id,
        result: capiConnectError("failed"),
        recordable: true,
      })),
    ]
  }

  const connected = await mapWithConcurrency(
    found,
    BULK_CONNECT_CONCURRENCY,
    connect,
  )
  found.forEach((integration, index) => {
    const outcome = connected[index]
    if (outcome?.status === "fulfilled") {
      results.push({
        integrationId: integration.id,
        result: outcome.value,
        recordable: true,
      })
      return
    }
    logger.error(
      {
        err: asError(outcome?.reason),
        workspaceId,
        integrationId: integration.id,
      },
      "Meta CAPI bulk connect failed unexpectedly for one integration",
    )
    results.push({
      integrationId: integration.id,
      result: capiConnectError("failed"),
      recordable: true,
    })
  })
  return results
}

const batchChannels = {
  messenger: (request) => connectBatch(messengerBatch, request),
  instagram: (request) => connectBatch(instagramBatch, request),
} satisfies Record<
  CapiOAuthChannel,
  (request: BatchRequest) => Promise<BatchIntegrationResult[]>
>

/**
 * Connects one integration (the single Connect button) through the same sequence a
 * bulk connect uses: reload, exchange the code, match the Page or account, store the
 * token and dataset. One integration is a batch of one, so the two paths cannot drift.
 */
export async function connectCapiIntegration(
  channel: CapiOAuthChannel,
  request: Omit<BatchRequest, "integrationIds"> & { integrationId: string },
): Promise<BatchIntegrationResult> {
  const { integrationId, ...rest } = request
  const [only] = await batchChannels[channel]({
    ...rest,
    integrationIds: [integrationId],
  })
  return (
    only ?? {
      integrationId,
      result: capiConnectError("failed"),
      recordable: false,
    }
  )
}

/**
 * Writes what each connect attempt left behind: an audit entry for a success, the
 * failure code on the integration for an attributable failure. One attempt is a
 * batch of one, so the single and the bulk callback share this. A failed audit
 * entry or failure record must not turn a finished connect into a failed one,
 * but it must not vanish either.
 */
export async function recordConnectOutcomes(input: {
  channel: CapiOAuthChannel
  workspaceId: string
  userId: string
  request: { ipAddress: string; userAgent: string | undefined }
  results: BatchIntegrationResult[]
}): Promise<void> {
  const { channel, workspaceId, userId, results } = input
  const settled = await mapWithConcurrency(
    results,
    BULK_CONNECT_CONCURRENCY,
    async ({ integrationId, result, recordable }) => {
      if (result.status === "success") {
        await auditService.record({
          userId,
          workspaceId,
          action: "update",
          detail: `connected the Conversions API for the ${channel} channel (integration ${integrationId})`,
          ipAddress: input.request.ipAddress,
          userAgent: input.request.userAgent,
        })
        return
      }
      if (recordable) {
        // Past the nonce and super-admin checks, so the failure is this admin's
        // attempt; the write is scoped to the workspace, the channel and the
        // integration, so an id of another workspace's row writes nothing.
        await metaConversionsService.recordConnectFailure({
          channel,
          workspaceId,
          integrationId,
          code: result.reason,
        })
      }
    },
  )
  settled.forEach((outcome, index) => {
    if (outcome.status === "rejected") {
      logger.error(
        {
          err: asError(outcome.reason),
          workspaceId,
          channel,
          integrationId: results[index]?.integrationId,
        },
        "Meta CAPI connect: writing the audit entry or failure record failed",
      )
    }
  })
}

/**
 * Finishes a bulk Conversions API connect: one Facebook confirmation for several
 * integrations of ONE channel.
 *
 * The OAuth `state` names no integration, so every id comes from the server-side
 * intent bound to the nonce cookie. In order: the nonce is consumed once; the
 * intent is loaded and deleted (a replay finds nothing); it must belong to this
 * workspace, user and channel; the caller must still be a super admin; each
 * integration is reloaded by id and workspace. Partial success never rolls back
 * the others: a failed integration keeps its own failure code for the setup
 * state, and only the counts travel back in the redirect.
 */
export async function completeMetaCapiBatchConnect(input: {
  channel: CapiOAuthChannel
  nonce: string
  workspaceId: string
  userId: string
  credentialConfig: ProviderCredentialConfig
  callbackUrl: string
  code: string
  request: { ipAddress: string; userAgent: string | undefined }
}): Promise<CapiConnectResult | CapiBatchOutcome | "notFound"> {
  const { channel, workspaceId, userId } = input
  if (!(await consumeOAuthNonce(input.nonce))) {
    logger.info(
      { workspaceId, userId, channel },
      "metaCapi bulk OAuth callback without the matching nonce cookie",
    )
    return capiConnectError("sessionExpired")
  }
  const intent = await bulkConnectIntentStore.take(input.nonce)
  if (!intent) {
    logger.info(
      { workspaceId, userId, channel },
      "metaCapi bulk OAuth callback without an intent (expired or replayed)",
    )
    return capiConnectError("sessionExpired")
  }
  if (
    intent.workspaceId !== workspaceId ||
    intent.userId !== userId ||
    intent.channel !== channel
  ) {
    logger.warn(
      { workspaceId, userId, channel },
      "metaCapi bulk OAuth callback: intent does not match the callback",
    )
    return "notFound"
  }
  try {
    await assertWorkspaceSuperAdmin(workspaceId)
  } catch {
    logger.info(
      { workspaceId, userId, channel },
      "metaCapi bulk OAuth callback: non-super-admin blocked",
    )
    return "notFound"
  }

  const results = await batchChannels[channel]({
    workspaceId,
    userId,
    integrationIds: intent.integrationIds,
    credentialConfig: input.credentialConfig,
    callbackUrl: input.callbackUrl,
    code: input.code,
  })

  await recordConnectOutcomes({
    channel,
    workspaceId,
    userId,
    request: input.request,
    results,
  })

  const connected = results.filter(
    ({ result }) => result.status === "success",
  ).length
  return {
    status: "batch",
    connected,
    failed: results.length - connected,
  }
}
