import { and, type DatabaseClient, db, eq, type SQL, sql } from "../../client"
import {
  ADS_ATTENTION_ACCOUNT_SUBJECT,
  type AdsAttentionKind,
  type AdvertisingAccountLifecycle,
  type AdvertisingNetwork,
} from "../../partials"
import {
  adsAttentionItemModel,
  advertisingAccountModel,
  advertisingAdModel,
  advertisingAdSetModel,
  advertisingCampaignModel,
} from "../../schema"

/*
 * Reads of the "Needs attention" list for the API (`ads.listAttention`). No
 * gate: a list is a snapshot, every writer commits whole transitions.
 */

/** A keyset position of the open list: `openedAt` as UTC text to the microsecond (a `Date` holds milliseconds) and the id. */
export type AdsAttentionListCursor = { openedAt: string; id: string }

/**
 * Which open items a caller sees, decided by the business service
 * (`packages/business/src/ads-attention/list.ts`) and applied here as SQL so
 * pages keep their size.
 */
export type AdsAttentionVisibility = {
  /** Per account lifecycle, the kinds shown; a lifecycle not listed hides every item of its accounts. */
  kindsByLifecycle: Partial<
    Record<AdvertisingAccountLifecycle, readonly AdsAttentionKind[]>
  >
  /** An open account-level item of one of these kinds hides every object-level item of the same account. */
  suppressingKinds: readonly AdsAttentionKind[]
}

export type AdsAttentionListInput = {
  workspaceId: string
  network?: AdvertisingNetwork
  adAccountKey?: string
  kind?: AdsAttentionKind
  visibility: AdsAttentionVisibility
  cursor?: AdsAttentionListCursor
  /** Rows to read; the caller asks for one more than it shows to know whether a next page exists. */
  limit: number
}

export type AdsAttentionListRow = {
  id: string
  kind: AdsAttentionKind
  network: AdvertisingNetwork
  adAccountKey: string
  subjectKey: string
  reasonCode: string | null
  episodeId: string
  /** ISO 8601, UTC, to the millisecond. */
  openedAt: string
  /** UTC text to the microsecond: the keyset position. */
  openedAtCursor: string
  accountName: string | null
  /** The stored name of the campaign, ad set or ad of an object-level item; null for the account or an object not stored. */
  objectName: string | null
}

/**
 * The accounts of the workspace (in any lifecycle of `lifecycles`, not
 * tombstoned) as a row-value list `(network, accountKey)`. Used under an OR
 * or a NOT, Postgres keeps it a hashed subplan built once per query from
 * `AdvertisingAccount_account_key` (bounded by the workspace's accounts), so
 * the item scan stays in index order and stops at the page's limit.
 */
const buildAccountsIn = (input: {
  workspaceId: string
  lifecycle: AdvertisingAccountLifecycle
}) => sql`("i"."network", "i"."adAccountKey") IN (
    SELECT ${advertisingAccountModel.network}, ${advertisingAccountModel.accountKey}
    FROM ${advertisingAccountModel}
    WHERE ${advertisingAccountModel.workspaceId} = ${input.workspaceId}
      AND ${advertisingAccountModel.lifecycle} = ${input.lifecycle}
      AND ${advertisingAccountModel.tombstonedAt} IS NULL
  )`

/** One OR of `(account in lifecycle L AND kind IN (...))`; false when no lifecycle is shown. */
function buildVisibilityCondition(
  workspaceId: string,
  visibility: AdsAttentionVisibility,
): SQL {
  const lifecycleConditions = Object.entries(visibility.kindsByLifecycle)
    .filter(([, kinds]) => kinds && kinds.length > 0)
    .map(
      ([lifecycle, kinds]) =>
        sql`("i"."kind" IN ${sql`(${sql.join(
          (kinds ?? []).map((kind) => sql`${kind}`),
          sql`, `,
        )})`} AND ${buildAccountsIn({
          workspaceId,
          lifecycle: lifecycle as AdvertisingAccountLifecycle,
        })})`,
    )
  return lifecycleConditions.length > 0
    ? sql`(${sql.join(lifecycleConditions, sql` OR `)})`
    : sql`false`
}

/**
 * An object-level item whose account has an open account-level item of a
 * suppressing kind. The suppressing items of the workspace are one hashed
 * subplan read from `AdsAttentionItem_subject_kind_key` (workspace prefix).
 */
function buildNotSuppressedCondition(
  workspaceId: string,
  suppressingKinds: readonly AdsAttentionKind[],
): SQL | undefined {
  if (suppressingKinds.length === 0) {
    return
  }
  return sql`NOT ("i"."subjectKey" <> ${ADS_ATTENTION_ACCOUNT_SUBJECT} AND ("i"."network", "i"."adAccountKey") IN (
    SELECT ${adsAttentionItemModel.network}, ${adsAttentionItemModel.adAccountKey}
    FROM ${adsAttentionItemModel}
    WHERE ${adsAttentionItemModel.workspaceId} = ${workspaceId}
      AND ${adsAttentionItemModel.subjectKey} = ${ADS_ATTENTION_ACCOUNT_SUBJECT}
      AND ${adsAttentionItemModel.kind} IN ${sql`(${sql.join(
        suppressingKinds.map((kind) => sql`${kind}`),
        sql`, `,
      )})`}
      AND ${adsAttentionItemModel.state} = 'open'
  ))`
}

/**
 * After the cursor, newest first. The redundant `openedAt <=` puts the cursor
 * time in the index condition of `AdsAttentionItem_workspaceId_open_idx`.
 */
const buildAfterCursorCondition = (cursor: AdsAttentionListCursor) =>
  sql`"i"."openedAt" <= ${cursor.openedAt}::timestamptz AND ("i"."openedAt", "i"."id") < (${cursor.openedAt}::timestamptz, ${cursor.id}::bigint)`

const UTC_MICROS = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`
const UTC_MILLIS = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`

/**
 * The workspace's open attention items a caller sees, newest first
 * (`openedAt DESC, id DESC`, the order of
 * `AdsAttentionItem_workspaceId_open_idx`). The page is chosen from the items
 * alone (visibility and suppression as hashed subplans, see above), then the
 * names are joined to its rows only, each on a unique key. An item whose
 * account row is missing or tombstoned is not shown (deletion drains its
 * items). Every value is a bound parameter.
 */
async function listVisibleOpenItems(
  input: AdsAttentionListInput,
  tx: DatabaseClient = db,
): Promise<AdsAttentionListRow[]> {
  const filters = [
    sql`"i"."workspaceId" = ${input.workspaceId}`,
    sql`"i"."state" = 'open'`,
    input.network === undefined
      ? undefined
      : sql`"i"."network" = ${input.network}`,
    input.adAccountKey === undefined
      ? undefined
      : sql`"i"."adAccountKey" = ${input.adAccountKey}`,
    input.kind === undefined ? undefined : sql`"i"."kind" = ${input.kind}`,
    buildVisibilityCondition(input.workspaceId, input.visibility),
    buildNotSuppressedCondition(
      input.workspaceId,
      input.visibility.suppressingKinds,
    ),
    input.cursor === undefined
      ? undefined
      : buildAfterCursorCondition(input.cursor),
  ].filter((filter): filter is SQL => filter !== undefined)
  const objectKey = sql`substr("page"."subjectKey", strpos("page"."subjectKey", ':') + 1)`
  const subjectLevel = sql`split_part("page"."subjectKey", ':', 1)`
  const result = await tx.execute<AdsAttentionListRow>(sql`
    WITH "page" AS (
      SELECT "i"."id", "i"."workspaceId", "i"."network", "i"."adAccountKey", "i"."subjectKey",
        "i"."kind", "i"."reasonCode", "i"."episodeId", "i"."openedAt"
      FROM ${adsAttentionItemModel} AS "i"
      WHERE ${sql.join(filters, sql` AND `)}
      ORDER BY "i"."openedAt" DESC NULLS LAST, "i"."id" DESC NULLS LAST
      LIMIT ${input.limit}
    )
    SELECT "page"."id"::text AS "id", "page"."kind", "page"."network", "page"."adAccountKey",
      "page"."subjectKey", "page"."reasonCode", "page"."episodeId"::text AS "episodeId",
      to_char("page"."openedAt" AT TIME ZONE 'UTC', ${sql.raw(UTC_MILLIS)}) AS "openedAt",
      to_char("page"."openedAt" AT TIME ZONE 'UTC', ${sql.raw(UTC_MICROS)}) AS "openedAtCursor",
      "account"."name" AS "accountName",
      coalesce("campaign"."name", "adSet"."name", "ad"."name") AS "objectName"
    FROM "page"
    JOIN ${advertisingAccountModel} AS "account"
      ON "account"."workspaceId" = "page"."workspaceId"
      AND "account"."network" = "page"."network"
      AND "account"."accountKey" = "page"."adAccountKey"
    LEFT JOIN ${advertisingCampaignModel} AS "campaign"
      ON ${subjectLevel} = 'campaign'
      AND "campaign"."advertisingAccountId" = "account"."id"
      AND "campaign"."campaignKey" = ${objectKey}
    LEFT JOIN ${advertisingAdSetModel} AS "adSet"
      ON ${subjectLevel} = 'adSet'
      AND "adSet"."advertisingAccountId" = "account"."id"
      AND "adSet"."adSetKey" = ${objectKey}
    LEFT JOIN ${advertisingAdModel} AS "ad"
      ON ${subjectLevel} = 'ad'
      AND "ad"."workspaceId" = "page"."workspaceId"
      AND "ad"."network" = "page"."network"
      AND "ad"."adKey" = ${objectKey}
    ORDER BY "page"."openedAt" DESC NULLS LAST, "page"."id" DESC NULLS LAST
  `)
  return result.rows
}

/** What the account check reads of a stored ad account (Google, TikTok): its lifecycle and the network's raw status. */
async function findAccountForCheck(
  input: {
    workspaceId: string
    network: AdvertisingNetwork
    adAccountKey: string
  },
  tx: DatabaseClient = db,
) {
  const [row] = await tx
    .select({
      lifecycle: advertisingAccountModel.lifecycle,
      providerStatus: advertisingAccountModel.providerStatus,
      isTombstoned: sql<boolean>`${advertisingAccountModel.tombstonedAt} IS NOT NULL`,
    })
    .from(advertisingAccountModel)
    .where(
      and(
        eq(advertisingAccountModel.workspaceId, input.workspaceId),
        eq(advertisingAccountModel.network, input.network),
        eq(advertisingAccountModel.accountKey, input.adAccountKey),
      ),
    )
    .limit(1)
  return row ?? null
}

export const adsAttentionReadRepository = {
  listVisibleOpenItems,
  findAccountForCheck,
}
