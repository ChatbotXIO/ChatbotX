import { messagingAdChannelTypes } from "@chatbotx.io/database/partials"
import {
  type MetaAdsGrantHolderRow,
  type MetaAdsGrantHolderTable,
  metaAdsGrantRepository,
} from "@chatbotx.io/database/repositories"
import {
  GRAPH_ERROR_CODE_INVALID_TOKEN,
  getAppScopedUserId,
  getGraphErrorCode,
} from "@chatbotx.io/integration-facebook-ads"
import { integrationFacebookAdsService } from "../integration-facebook-ads"
import { decryptFacebookAdsAuth } from "../integration-facebook-ads/connection-handle"
import { logger } from "../logger"
import { messagingAdsConnectionService } from "../messaging-ads-connection"

const DEFAULT_PAGE_SIZE = 200

/** Marks a row `invalid` only while it still holds the auth it was read with (a reconnect wins). */
const MARK_INVALID_IF_UNCHANGED: {
  [Table in MetaAdsGrantHolderTable]: (
    row: MetaAdsGrantHolderRow<Table>,
  ) => Promise<unknown>
} = {
  integrationFacebookAds: (row) =>
    integrationFacebookAdsService.markInvalidIfUnchanged({
      id: row.id,
      workspaceId: row.workspaceId,
      authSnapshot: row.auth,
    }),
  messagingAdsConnection: (row) =>
    messagingAdsConnectionService.markInvalidIfUnchanged({
      id: row.id,
      workspaceId: row.workspaceId,
      channel: messagingAdChannelTypes.parse(row.channel),
      integrationId:
        row.integrationWhatsappId ??
        row.integrationMessengerId ??
        row.integrationInstagramId ??
        "",
      authSnapshot: row.auth,
    }),
  facebookMarketingMessagesAuth: (row) =>
    metaAdsGrantRepository.markInvalidIfUnchanged(
      "facebookMarketingMessagesAuth",
      { id: row.id, workspaceId: row.workspaceId, authSnapshot: row.auth },
    ),
}

const BACKFILL_TABLES = Object.keys(
  MARK_INVALID_IF_UNCHANGED,
) as MetaAdsGrantHolderTable[]

export type MetaAdsFacebookUserBackfillSummary = {
  scanned: number
  filled: number
  /** Token rejected by Meta (190): the row was flagged `invalid`. */
  invalidated: number
  /** Unreadable auth or a transient Graph failure: left unknown for a re-run. */
  skipped: number
}

type RowOutcome = keyof Omit<MetaAdsFacebookUserBackfillSummary, "scanned">

const backfillRow = async <Table extends MetaAdsGrantHolderTable>(
  table: Table,
  row: MetaAdsGrantHolderRow<Table>,
): Promise<RowOutcome> => {
  let accessToken: string
  try {
    accessToken = (await decryptFacebookAdsAuth(row.auth)).accessToken
  } catch (err) {
    logger.warn({ err, table, id: row.id }, "Backfill: auth is unreadable")
    return "skipped"
  }
  try {
    const facebookUserId = await getAppScopedUserId(accessToken)
    await metaAdsGrantRepository.setFacebookUserIdIfUnchanged(table, {
      id: row.id,
      facebookUserId,
      authSnapshot: row.auth,
    })
    return "filled"
  } catch (err) {
    if (getGraphErrorCode(err) === GRAPH_ERROR_CODE_INVALID_TOKEN) {
      await MARK_INVALID_IF_UNCHANGED[table](row)
      return "invalidated"
    }
    logger.warn(
      { err, table, id: row.id },
      "Backfill: Facebook user lookup failed",
    )
    return "skipped"
  }
}

/**
 * Fills `facebookUserId` on connections stored before it was recorded, so their
 * disconnects can tell whether another connection still needs the ads grant.
 * Covers the three tables with a stored user token. Messenger Pages are not
 * covered: their `userInfo` is stored whole (user id and token together), so a
 * Page with no `userId` has no user token to look the user up with.
 * Bounded keyset pages, one row at a time; safe to re-run (a row that already
 * has a user is never selected, and a re-grant between the read and the write
 * is never stamped with the old token's user).
 */
export const backfillMetaAdsFacebookUserIds = async (
  options: { pageSize?: number } = {},
): Promise<MetaAdsFacebookUserBackfillSummary> => {
  const limit = options.pageSize ?? DEFAULT_PAGE_SIZE
  const summary: MetaAdsFacebookUserBackfillSummary = {
    scanned: 0,
    filled: 0,
    invalidated: 0,
    skipped: 0,
  }
  for (const table of BACKFILL_TABLES) {
    let afterId: string | undefined
    while (true) {
      const rows = await metaAdsGrantRepository.listMissingFacebookUserId(
        table,
        { afterId, limit },
      )
      for (const row of rows) {
        summary[await backfillRow(table, row)] += 1
        summary.scanned += 1
      }
      if (rows.length < limit) {
        break
      }
      afterId = rows.at(-1)?.id
    }
  }
  logger.info(summary, "Meta ads Facebook user backfill done")
  return summary
}
