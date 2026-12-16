import {
  buildFacebookAdsContext,
  type FacebookAdsContext,
  listRetargetContacts,
  resolveRetargetSource,
  withBlockedOwnerGuard,
  withTokenInvalidation,
  workspaceService,
} from "@chatbotx.io/business"
import {
  classifyAdsProviderError,
  integration as integrationFacebookAds,
} from "@chatbotx.io/integration-facebook-ads"
import type { AdsConversionJobSyncRetargetAudience } from "@chatbotx.io/worker-config"
import { normalizeError } from "universal-error-normalizer"
import { logger } from "../../../lib/logger"

type SyncRetargetAudienceData = AdsConversionJobSyncRetargetAudience["data"]
type RetargetContact = { email?: string | null; phoneNumber?: string | null }

const RETARGET_CONTACT_PAGE_SIZE = 500
const META_AUDIENCE_BATCH_SIZE = 5000

function isRetryableFacebookAdsError(error: unknown): boolean {
  if (
    error instanceof Error &&
    "isRetryable" in error &&
    error.isRetryable === true
  ) {
    return true
  }

  if (
    error instanceof Error &&
    "httpStatusCode" in error &&
    typeof error.httpStatusCode === "number"
  ) {
    return error.httpStatusCode === 429 || error.httpStatusCode >= 500
  }

  return false
}

async function flushBatch(input: {
  ctx: FacebookAdsContext
  customAudienceId: string
  contacts: RetargetContact[]
  fallbackCountry?: string | null
}): Promise<{ received: number; batches: number }> {
  if (input.contacts.length === 0) {
    return { received: 0, batches: 0 }
  }

  return await integrationFacebookAds.runAction("bulkSyncHashedAudienceUsers", {
    ctx: input.ctx,
    props: {
      customAudienceId: input.customAudienceId,
      operation: "add",
      contacts: input.contacts,
      fallbackCountry: input.fallbackCountry,
    },
  })
}

async function buildSyncRetargetAudienceContext(
  data: SyncRetargetAudienceData,
) {
  const [ctx, workspace] = await Promise.all([
    buildFacebookAdsContext(data.workspaceId),
    workspaceService.findById({ id: data.workspaceId }),
  ])
  return { ctx, workspace }
}

async function syncRetargetAudiencePages(input: {
  data: SyncRetargetAudienceData
  ctx: FacebookAdsContext
  fallbackCountry?: string | null
}): Promise<{ received: number; batches: number }> {
  let afterId: string | undefined
  // The two sources page by different cursors, so the run reads from one.
  const source = await resolveRetargetSource()
  let pendingContacts: RetargetContact[] = []
  let totalReceived = 0
  let totalBatches = 0

  for (;;) {
    const { rows, hasMore } = await listRetargetContacts({
      workspaceId: input.data.workspaceId,
      segment: input.data.segment,
      adId: input.data.adId,
      integrationWhatsappId: input.data.integrationWhatsappId,
      channel: input.data.channel,
      integrationMessengerId: input.data.integrationMessengerId,
      integrationInstagramId: input.data.integrationInstagramId,
      since: input.data.since,
      until: input.data.until,
      afterId,
      limit: RETARGET_CONTACT_PAGE_SIZE,
      source,
    })

    pendingContacts.push(
      ...rows.map((row) => ({
        email: row.email,
        phoneNumber: row.phoneNumber,
      })),
    )

    while (pendingContacts.length >= META_AUDIENCE_BATCH_SIZE) {
      const contacts = pendingContacts.slice(0, META_AUDIENCE_BATCH_SIZE)
      pendingContacts = pendingContacts.slice(META_AUDIENCE_BATCH_SIZE)
      const result = await flushBatch({
        ctx: input.ctx,
        customAudienceId: input.data.customAudienceId,
        contacts,
        fallbackCountry: input.fallbackCountry,
      })
      totalReceived += result.received
      totalBatches += result.batches
      logger.info(
        {
          workspaceId: input.data.workspaceId,
          customAudienceId: input.data.customAudienceId,
          received: totalReceived,
          batches: totalBatches,
        },
        "Synced CTWA retarget audience batch",
      )
    }

    afterId = rows.at(-1)?.id
    if (!(hasMore && afterId)) {
      break
    }
  }

  const result = await flushBatch({
    ctx: input.ctx,
    customAudienceId: input.data.customAudienceId,
    contacts: pendingContacts,
    fallbackCountry: input.fallbackCountry,
  })
  totalReceived += result.received
  totalBatches += result.batches

  return { received: totalReceived, batches: totalBatches }
}

function handleSyncRetargetAudienceError(
  data: SyncRetargetAudienceData,
  error: unknown,
): void {
  // `withTokenInvalidation` has already flagged the connection.
  if (classifyAdsProviderError(error).category === "tokenInvalid") {
    logger.error(
      {
        workspaceId: data.workspaceId,
        customAudienceId: data.customAudienceId,
        err: normalizeError(error),
      },
      "Stopped CTWA retarget audience sync because Facebook Ads auth is invalid",
    )
    return
  }

  if (isRetryableFacebookAdsError(error)) {
    throw error
  }

  logger.error(
    {
      workspaceId: data.workspaceId,
      customAudienceId: data.customAudienceId,
      err: normalizeError(error),
    },
    "Stopped CTWA retarget audience sync after terminal Facebook Ads error",
  )
}

export async function handleSyncRetargetAudience(
  data: SyncRetargetAudienceData,
): Promise<void> {
  await withBlockedOwnerGuard(data.workspaceId, async () => {
    const { ctx, workspace } = await buildSyncRetargetAudienceContext(data)
    let totals: { received: number; batches: number }

    try {
      totals = await withTokenInvalidation(ctx, () =>
        syncRetargetAudiencePages({
          data,
          ctx,
          fallbackCountry: workspace?.targetCountry,
        }),
      )
    } catch (error) {
      handleSyncRetargetAudienceError(data, error)
      return
    }

    logger.info(
      {
        workspaceId: data.workspaceId,
        customAudienceId: data.customAudienceId,
        received: totals.received,
        batches: totals.batches,
      },
      "Completed CTWA retarget audience sync",
    )
  })
}
