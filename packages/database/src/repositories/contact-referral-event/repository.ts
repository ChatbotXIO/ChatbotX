import { alias } from "drizzle-orm/pg-core"
import {
  type AnyColumn,
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  lt,
  max,
  ne,
  or,
  type SQL,
  sql,
} from "../../client"
import {
  MAX_SIGNED_BIGINT,
  POSITIVE_BIGINT_PATTERN,
} from "../../partials/contact-activity"
import {
  type AdsConversionEventType,
  adsConversionEventModel,
  type ContactReferralEventProvider,
  contactReferralEventModel,
  conversionEventModel,
} from "../../schema"
import type { ContactReferralEventModel } from "../../types"
import { likeContains } from "../../utils"

/** The newest Meta ad touch of an inbox: when it reached us and its ad copy. */
export type LatestMetaAdTouch = Pick<
  ContactReferralEventModel,
  "occurredAt" | "sourceUrl" | "metadata"
>

/**
 * How many of a workspace's newest ad touches the ad picker looks at. A fixed
 * index range scan, so the cost does not grow with the workspace; an ad that
 * has not been touched recently is not offered.
 */
export const RECENT_AD_TOUCH_SCAN_LIMIT = 2000

export type RecentAd = {
  adId: string
  title: string | null
  /** The ad platform of the ad's latest touch that carried one. */
  provider: ContactReferralEventProvider | null
}

/** One ad touch of a contact, as shown on its profile (no click ids). */
export type ContactAdTouch = Pick<
  ContactReferralEventModel,
  | "id"
  | "channel"
  | "provider"
  | "occurredAt"
  | "adId"
  | "campaignId"
  | "adGroupId"
  | "source"
  | "sourceUrl"
  | "metadata"
>

/** The ad touch an outcome is credited to (`findWinningAdTouch`). */
export type WinningAdTouch = Pick<
  ContactReferralEventModel,
  | "id"
  | "contactInboxId"
  | "channel"
  | "provider"
  | "occurredAt"
  | "adId"
  | "campaignId"
  | "adGroupId"
>

/** How long before an outcome a touch can still win it. */
export const AD_TOUCH_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000

/** How long after an outcome a touch that was detected late can still win it. */
export const AD_TOUCH_LATE_DETECTION_MS = 72 * 60 * 60 * 1000

export type ContactAdTouchCursor = { occurredAt: Date; id: string }

type AdTouchStatsRow = {
  adId: string
  /** The ad's latest headline within the range. */
  title: string | null
  anyTouchContacts: number
  firstTouchContacts: number
}

type LinkedConversionRow = {
  adId: string
  eventType: AdsConversionEventType
  currency: string | null
  count: number
  amount: string
}

export type AdStatsRange = {
  workspaceId: string
  since: Date
  until: Date
  channel?: string
}

export type ContactReferralEventCreateValues = Omit<
  typeof contactReferralEventModel.$inferInsert,
  "id"
>

/**
 * Every ad touch of a workspace; `withAdId` drops touches without an ad id. An
 * empty string is not an ad id: a provider can send one, and it must never be
 * listed or take a slot in a capped list.
 */
const adTouchScope = (workspaceId: string, { withAdId = false } = {}) =>
  and(
    eq(contactReferralEventModel.workspaceId, workspaceId),
    eq(contactReferralEventModel.type, "ad"),
    withAdId ? isNotNull(contactReferralEventModel.adId) : undefined,
    withAdId ? ne(contactReferralEventModel.adId, "") : undefined,
  )

/**
 * Ids the "Clicked ad" filter accepts: a positive bigint. Applied in SQL, before
 * the picker's LIMIT, so an unusable id never takes a slot from a usable one.
 */
const filterableAdId = (adId: AnyColumn) =>
  sql`(${adId} ~ ${POSITIVE_BIGINT_PATTERN.source} AND (length(${adId}) < ${MAX_SIGNED_BIGINT.toString().length} OR (length(${adId}) = ${MAX_SIGNED_BIGINT.toString().length} AND ${adId} <= ${MAX_SIGNED_BIGINT.toString()})))`

/**
 * Meta reports one Messenger ad click twice when the customer also writes: a
 * `messaging_referrals` event, then the message repeating the same ad, with no
 * click id to join them. In production 95% of such pairs are at most 12 seconds
 * apart, while real repeat clicks are days apart.
 */
const AD_CLICK_PAIR_WINDOW = "30 seconds"

/** A referral event is keyed by its timestamp, a message by its `mid`. */
const REFERRAL_EVENT_KEY_PATTERN = ":[0-9]+$"

/**
 * Drops a message's touch when the referral event of the same click is logged,
 * so the click is listed once, at the time of the click. Both rows stay stored.
 */
const isNotRepeatedAdClick = (): SQL => {
  const touch = contactReferralEventModel
  const click = alias(contactReferralEventModel, "click")
  return sql`NOT (
    ${touch.channel} = 'messenger'
    AND ${touch.provider} = 'meta'
    AND ${touch.clickId} IS NULL
    AND ${touch.dedupKey} !~ ${REFERRAL_EVENT_KEY_PATTERN}
    AND EXISTS (
      SELECT 1 FROM ${contactReferralEventModel} "click"
      WHERE ${click.workspaceId} = ${touch.workspaceId}
        AND ${click.contactId} = ${touch.contactId}
        AND ${click.contactInboxId} = ${touch.contactInboxId}
        AND ${click.type} = ${touch.type}
        AND ${click.provider} = ${touch.provider}
        AND ${click.adId} = ${touch.adId}
        AND ${click.dedupKey} ~ ${REFERRAL_EVENT_KEY_PATTERN}
        AND ${click.occurredAt} BETWEEN ${touch.occurredAt} - ${AD_CLICK_PAIR_WINDOW}::interval
          AND ${touch.occurredAt} + ${AD_CLICK_PAIR_WINDOW}::interval
    )
  )`
}

const pinnedTouchFilter = (input: {
  clickId?: string | null
  adId?: string | null
}) => {
  if (input.clickId) {
    return eq(contactReferralEventModel.clickId, input.clickId)
  }
  return input.adId ? eq(contactReferralEventModel.adId, input.adId) : undefined
}

/**
 * The distinct ad ids of many contacts in one query (an export page, or one
 * contact), each capped at `limitPerContact`, oldest touch first. A contact with
 * no ad touch has no entry. Rides the (workspaceId, contactId, occurredAt)
 * index, so a page costs one index range scan per contact, not one query per
 * contact. The only implementation of this list, so `{{ad_ids}}` and the
 * contact export cannot drift apart.
 */
const listAdIdsByContacts = async (
  input: {
    workspaceId: string
    contactIds: string[]
    limitPerContact: number
  },
  tx: DatabaseClient = db,
): Promise<Map<string, string[]>> => {
  const adIdsByContact = new Map<string, string[]>()
  if (input.contactIds.length === 0) {
    return adIdsByContact
  }

  const result = await tx.execute<{ contactId: string; adId: string }>(sql`
    SELECT "contactId", "adId"
    FROM (
      SELECT "contactId", "adId",
        row_number() OVER (
          PARTITION BY "contactId"
          ORDER BY MIN("occurredAt"), "adId"
        ) AS "position"
      FROM ${contactReferralEventModel}
      WHERE ${adTouchScope(input.workspaceId, { withAdId: true })}
        AND "contactId" = ANY(ARRAY[${sql.join(
          input.contactIds.map((id) => sql`${id}`),
          sql`, `,
        )}]::bigint[])
      GROUP BY "contactId", "adId"
    ) ranked
    WHERE "position" <= ${input.limitPerContact}
    ORDER BY "contactId", "position"
  `)

  for (const { contactId, adId } of result.rows) {
    const adIds = adIdsByContact.get(contactId)
    if (adIds) {
      adIds.push(adId)
    } else {
      adIdsByContact.set(contactId, [adId])
    }
  }
  return adIdsByContact
}

/** The pin of one `findLatestAdTouchIds` lookup: the chat and the click or ad its conversion is credited to. */
export type LatestAdTouchPin = {
  contactInboxId: string
  clickId?: string | null
  adId?: string | null
}

/** The key of a pin in the map `findLatestAdTouchIds` returns. */
export const latestAdTouchKey = (pin: LatestAdTouchPin): string =>
  JSON.stringify([pin.contactInboxId, pin.clickId || null, pin.adId || null])

/** The newest ad touch within `scope` that wins an outcome at `at` (exact timestamptz text). */
const selectWinningAdTouch = async (
  workspaceId: string,
  scope: SQL | undefined,
  at: string,
  tx: DatabaseClient,
): Promise<WinningAdTouch | null> => {
  const outcomeAt = sql`${at}::timestamptz`
  const [row] = await tx
    .select({
      id: contactReferralEventModel.id,
      contactInboxId: contactReferralEventModel.contactInboxId,
      channel: contactReferralEventModel.channel,
      provider: contactReferralEventModel.provider,
      occurredAt: contactReferralEventModel.occurredAt,
      adId: contactReferralEventModel.adId,
      campaignId: contactReferralEventModel.campaignId,
      adGroupId: contactReferralEventModel.adGroupId,
    })
    .from(contactReferralEventModel)
    .where(
      and(
        adTouchScope(workspaceId),
        scope,
        sql`${contactReferralEventModel.occurredAt} >= ${outcomeAt} - ${AD_TOUCH_LOOKBACK_MS}::float8 * interval '1 millisecond'`,
        sql`${contactReferralEventModel.occurredAt} <= ${outcomeAt}`,
        sql`${contactReferralEventModel.createdAt} <= ${outcomeAt} + ${AD_TOUCH_LATE_DETECTION_MS}::float8 * interval '1 millisecond'`,
      ),
    )
    .orderBy(
      desc(contactReferralEventModel.occurredAt),
      desc(contactReferralEventModel.id),
    )
    .limit(1)
  return row ?? null
}

export const contactReferralEventRepository = {
  /**
   * The ad touch an outcome at `at` (exact timestamptz text) is credited to:
   * the newest touch of the contact inbox that reached us in the 7 days up to
   * `at` and was stored no later than 72 hours after it (a touch can be
   * detected late). The bounds are computed by PostgreSQL from the exact text,
   * so microseconds are kept. Served by `ContactReferralEvent_attribution_touch_idx`.
   */
  async findWinningAdTouch(
    input: { workspaceId: string; contactInboxId: string; at: string },
    tx: DatabaseClient = db,
  ): Promise<WinningAdTouch | null> {
    return await selectWinningAdTouch(
      input.workspaceId,
      eq(contactReferralEventModel.contactInboxId, input.contactInboxId),
      input.at,
      tx,
    )
  },

  /**
   * The same winner as {@link findWinningAdTouch}, over every contact inbox of
   * the contact: an order is credited to the contact's newest ad touch on any
   * inbox. Served by `ContactReferralEvent_workspaceId_contactId_occurredAt_idx`.
   */
  async findWinningAdTouchForContact(
    input: { workspaceId: string; contactId: string; at: string },
    tx: DatabaseClient = db,
  ): Promise<WinningAdTouch | null> {
    return await selectWinningAdTouch(
      input.workspaceId,
      eq(contactReferralEventModel.contactId, input.contactId),
      input.at,
      tx,
    )
  },

  /** `null` when the touch was already recorded (webhook retry, repeat lookup). */
  async insertIgnoreDuplicate(
    values: ContactReferralEventCreateValues,
    tx: DatabaseClient = db,
  ): Promise<ContactReferralEventModel | null> {
    const [row] = await tx
      .insert(contactReferralEventModel)
      .values(values)
      .onConflictDoNothing({
        target: [
          contactReferralEventModel.workspaceId,
          contactReferralEventModel.contactInboxId,
          contactReferralEventModel.dedupKey,
        ],
      })
      .returning()

    return row ?? null
  },

  /**
   * The newest ad touch of a contact inbox, pinned to one click id or, when the
   * touch has none (Messenger/Instagram), to one ad. `null` when none matches
   * (a contact whose ad predates the log, or an ad that is no longer the one
   * the conversion was credited to).
   */
  async findLatestAdTouchId(
    input: {
      workspaceId: string
      contactInboxId: string
      provider: ContactReferralEventProvider
      clickId?: string | null
      adId?: string | null
    },
    tx: DatabaseClient = db,
  ): Promise<string | null> {
    const [row] = await tx
      .select({ id: contactReferralEventModel.id })
      .from(contactReferralEventModel)
      .where(
        and(
          adTouchScope(input.workspaceId),
          eq(contactReferralEventModel.contactInboxId, input.contactInboxId),
          eq(contactReferralEventModel.provider, input.provider),
          pinnedTouchFilter(input),
        ),
      )
      .orderBy(
        desc(contactReferralEventModel.occurredAt),
        desc(contactReferralEventModel.id),
      )
      .limit(1)

    return row?.id ?? null
  },

  /**
   * `findLatestAdTouchId` for many pins in ONE statement: the newest ad touch
   * of each contact inbox, pinned as the single lookup is (to the click id
   * when there is one, else to the ad id, else not pinned). One index probe per
   * pin, one round trip for any number of pins. The map is keyed by
   * `latestAdTouchKey(pin)`; a pin with no touch has no entry.
   */
  async findLatestAdTouchIds(
    input: {
      workspaceId: string
      provider: ContactReferralEventProvider
      pins: LatestAdTouchPin[]
    },
    tx: DatabaseClient = db,
  ): Promise<Map<string, string>> {
    const touchIds = new Map<string, string>()
    if (input.pins.length === 0) {
      return touchIds
    }
    const asArray = (values: (string | null)[], type: string) =>
      sql`ARRAY[${sql.join(
        values.map((value) => sql`${value}`),
        sql`, `,
      )}]::${sql.raw(type)}[]`
    const result = await tx.execute<{
      contactInboxId: string
      clickId: string | null
      adId: string | null
      id: string
    }>(sql`
      SELECT pin.ci::text AS "contactInboxId", pin.click AS "clickId", pin.ad AS "adId", touch.id::text AS id
      FROM unnest(
        ${asArray(
          input.pins.map((pin) => pin.contactInboxId),
          "bigint",
        )},
        ${asArray(
          input.pins.map((pin) => pin.clickId || null),
          "text",
        )},
        ${asArray(
          input.pins.map((pin) => pin.adId || null),
          "text",
        )}
      ) AS pin(ci, click, ad)
      CROSS JOIN LATERAL (
        SELECT e.id
        FROM ${contactReferralEventModel} e
        WHERE e."workspaceId" = ${input.workspaceId}::bigint
          AND e."type" = 'ad'
          AND e."contactInboxId" = pin.ci
          AND e."provider" = ${input.provider}
          AND CASE
            WHEN pin.click IS NOT NULL THEN e."clickId" = pin.click
            WHEN pin.ad IS NOT NULL THEN e."adId" = pin.ad
            ELSE true
          END
        ORDER BY e."occurredAt" DESC, e.id DESC
        LIMIT 1
      ) touch
    `)
    for (const row of result.rows) {
      touchIds.set(
        latestAdTouchKey({
          contactInboxId: row.contactInboxId,
          clickId: row.clickId,
          adId: row.adId,
        }),
        row.id,
      )
    }
    return touchIds
  },

  /**
   * The ads a workspace's newest touches came from, most recently touched
   * first, with each ad's latest headline and ad platform. `search` matches
   * the ad id or the headline; `adIds` narrows to those ads (label lookup);
   * `provider` keeps only touches of that ad platform, before the newest
   * touches are cut, so it lists that platform's recent ads.
   */
  async listRecentAds(
    input: {
      workspaceId: string
      limit: number
      search?: string
      adIds?: string[]
      provider?: ContactReferralEventProvider
    },
    tx: DatabaseClient = db,
  ): Promise<RecentAd[]> {
    const recent = tx
      .select({
        adId: contactReferralEventModel.adId,
        title: sql<
          string | null
        >`${contactReferralEventModel.metadata}->>'adTitle'`.as("title"),
        provider: contactReferralEventModel.provider,
        occurredAt: contactReferralEventModel.occurredAt,
      })
      .from(contactReferralEventModel)
      .where(
        and(
          adTouchScope(input.workspaceId, { withAdId: true }),
          filterableAdId(contactReferralEventModel.adId),
          input.provider
            ? eq(contactReferralEventModel.provider, input.provider)
            : undefined,
        ),
      )
      .orderBy(desc(contactReferralEventModel.occurredAt))
      .limit(RECENT_AD_TOUCH_SCAN_LIMIT)
      .as("recent")

    const pattern = input.search ? likeContains(input.search) : undefined
    const rows = await tx
      .select({
        adId: recent.adId,
        title: sql<
          string | null
        >`(array_agg(${recent.title} ORDER BY ${recent.occurredAt} DESC) FILTER (WHERE ${recent.title} IS NOT NULL))[1]`,
        provider: sql<ContactReferralEventProvider | null>`(array_agg(${recent.provider} ORDER BY ${recent.occurredAt} DESC) FILTER (WHERE ${recent.provider} IS NOT NULL))[1]`,
      })
      .from(recent)
      .where(
        and(
          input.adIds ? inArray(recent.adId, input.adIds) : undefined,
          pattern
            ? or(ilike(recent.adId, pattern), ilike(recent.title, pattern))
            : undefined,
        ),
      )
      .groupBy(recent.adId)
      .orderBy(desc(max(recent.occurredAt)))
      .limit(input.limit)

    return rows.flatMap(({ adId, title, provider }) =>
      adId ? [{ adId, title, provider }] : [],
    )
  },

  /**
   * A contact's ad touches, newest first, keyset-paginated; a click Meta
   * delivered twice is one touch (`isNotRepeatedAdClick`). Fetches one row past
   * `limit` so the caller can tell whether another page exists.
   */
  async listAdTouchesByContact(
    input: {
      workspaceId: string
      contactId: string
      limit: number
      cursor?: ContactAdTouchCursor
    },
    tx: DatabaseClient = db,
  ): Promise<ContactAdTouch[]> {
    return await tx
      .select({
        id: contactReferralEventModel.id,
        channel: contactReferralEventModel.channel,
        provider: contactReferralEventModel.provider,
        occurredAt: contactReferralEventModel.occurredAt,
        adId: contactReferralEventModel.adId,
        campaignId: contactReferralEventModel.campaignId,
        adGroupId: contactReferralEventModel.adGroupId,
        source: contactReferralEventModel.source,
        sourceUrl: contactReferralEventModel.sourceUrl,
        metadata: contactReferralEventModel.metadata,
      })
      .from(contactReferralEventModel)
      .where(
        and(
          adTouchScope(input.workspaceId),
          eq(contactReferralEventModel.contactId, input.contactId),
          isNotRepeatedAdClick(),
          input.cursor
            ? or(
                lt(
                  contactReferralEventModel.occurredAt,
                  input.cursor.occurredAt,
                ),
                and(
                  eq(
                    contactReferralEventModel.occurredAt,
                    input.cursor.occurredAt,
                  ),
                  lt(contactReferralEventModel.id, input.cursor.id),
                ),
              )
            : undefined,
        ),
      )
      .orderBy(
        desc(contactReferralEventModel.occurredAt),
        desc(contactReferralEventModel.id),
      )
      .limit(input.limit + 1)
  },

  /**
   * Per ad over a time range: contacts that touched it, and contacts whose
   * FIRST touch in the range was it. Reads only the range, by the
   * (workspaceId, type, occurredAt) index; the caller bounds the range.
   */
  async aggregateAdTouchStats(
    input: AdStatsRange & { limit: number },
    tx: DatabaseClient = db,
  ): Promise<AdTouchStatsRow[]> {
    const channelFilter = input.channel
      ? sql`AND "channel" = ${input.channel}`
      : sql``
    const result = await tx.execute<AdTouchStatsRow>(sql`
      WITH touches AS (
        SELECT "contactId", "adId", "occurredAt", "id",
          "metadata"->>'adTitle' AS "title"
        FROM ${contactReferralEventModel}
        WHERE ${adTouchScope(input.workspaceId, { withAdId: true })}
          AND "occurredAt" >= ${input.since.toISOString()}::timestamptz
          AND "occurredAt" <= ${input.until.toISOString()}::timestamptz
          ${channelFilter}
      ),
      firsts AS (
        SELECT DISTINCT ON ("contactId") "contactId", "adId"
        FROM touches
        ORDER BY "contactId", "occurredAt", "id"
      )
      SELECT any_touch."adId" AS "adId",
        any_touch."title" AS "title",
        any_touch."contacts" AS "anyTouchContacts",
        COALESCE(first_touch."contacts", 0) AS "firstTouchContacts"
      FROM (
        SELECT "adId", COUNT(DISTINCT "contactId")::int AS "contacts",
          (array_agg("title" ORDER BY "occurredAt" DESC)
            FILTER (WHERE "title" IS NOT NULL))[1] AS "title"
        FROM touches GROUP BY "adId"
      ) any_touch
      LEFT JOIN (
        SELECT "adId", COUNT(*)::int AS "contacts"
        FROM firsts GROUP BY "adId"
      ) first_touch ON first_touch."adId" = any_touch."adId"
      ORDER BY any_touch."contacts" DESC, any_touch."adId"
      LIMIT ${input.limit}
    `)

    return result.rows
  },

  /**
   * Meta conversions credited to the given ads' touches, by type and currency.
   * Google conversions are not counted: their rows carry no lead/purchase type.
   */
  async aggregateMetaLinkedConversions(
    input: AdStatsRange & {
      adIds: string[]
      /** Only the conversions not yet delivered: the history holds the terminal ones. */
      onlyPending?: boolean
    },
    tx: DatabaseClient = db,
  ): Promise<LinkedConversionRow[]> {
    if (input.adIds.length === 0) {
      return []
    }

    const channelFilter = input.channel
      ? sql`AND e."channel" = ${input.channel}`
      : sql``
    const pendingFilter = input.onlyPending
      ? sql`AND e."capiStatus" IN ('pending', 'sending')`
      : sql``
    const result = await tx.execute<LinkedConversionRow>(sql`
      SELECT r."adId" AS "adId", e."eventType" AS "eventType",
        e."currency" AS "currency", COUNT(*)::int AS "count",
        COALESCE(SUM(e."value"), 0)::text AS "amount"
      FROM ${adsConversionEventModel} e
      JOIN ${contactReferralEventModel} r ON r."id" = e."referralEventId"
      WHERE e."workspaceId" = ${input.workspaceId}::bigint
        AND e."occurredAt" >= ${input.since.toISOString()}::timestamptz
        AND e."occurredAt" <= ${input.until.toISOString()}::timestamptz
        AND r."adId" = ANY(ARRAY[${sql.join(
          input.adIds.map((adId) => sql`${adId}`),
          sql`, `,
        )}]::text[])
        ${channelFilter}
        ${pendingFilter}
      GROUP BY r."adId", e."eventType", e."currency"
    `)

    return result.rows
  },

  /**
   * `aggregateMetaLinkedConversions` over the Conversions history (the last 13
   * months of terminal Auto send events), for when the working table no longer
   * holds the events older than its window. The caller keeps `since` inside
   * the raw history.
   */
  async aggregateMetaLinkedConversionsFromHistory(
    input: AdStatsRange & { adIds: string[] },
    tx: DatabaseClient = db,
  ): Promise<LinkedConversionRow[]> {
    if (input.adIds.length === 0) {
      return []
    }

    const channelFilter = input.channel
      ? sql`AND e."channel" = ${input.channel}`
      : sql``
    const result = await tx.execute<LinkedConversionRow>(sql`
      SELECT r."adId" AS "adId", e."event" AS "eventType",
        e."currency" AS "currency", COUNT(*)::int AS "count",
        COALESCE(SUM(e."value"), 0)::text AS "amount"
      FROM ${conversionEventModel} e
      JOIN ${contactReferralEventModel} r ON r."id" = e."referralId"
      WHERE e."workspaceId" = ${input.workspaceId}::bigint
        AND e."originStore" = 'adsConversion'
        AND e."occurredAt" >= ${input.since.toISOString()}::timestamptz
        AND e."occurredAt" <= ${input.until.toISOString()}::timestamptz
        AND r."adId" = ANY(ARRAY[${sql.join(
          input.adIds.map((adId) => sql`${adId}`),
          sql`, `,
        )}]::text[])
        ${channelFilter}
      GROUP BY r."adId", e."event", e."currency"
    `)

    return result.rows
  },

  /**
   * The distinct ad ids a contact arrived through, oldest touch first. A touch
   * without an ad id (a Google click read from Zalo) has nothing to list.
   */
  async listAdIdsByContact(
    input: { workspaceId: string; contactId: string; limit: number },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const adIdsByContact = await listAdIdsByContacts(
      {
        workspaceId: input.workspaceId,
        contactIds: [input.contactId],
        limitPerContact: input.limit,
      },
      tx,
    )
    return adIdsByContact.get(input.contactId) ?? []
  },

  listAdIdsByContacts,

  /**
   * When the contact last arrived through an ad on this inbox, or null when
   * no touch was logged there. Walks the `(workspaceId, contactId, occurredAt)`
   * index newest first and stops at the first ad touch of the inbox.
   */
  async findLatestAdTouchAt(
    input: { workspaceId: string; contactId: string; contactInboxId: string },
    tx: DatabaseClient = db,
  ): Promise<Date | null> {
    const [row] = await tx
      .select({ occurredAt: contactReferralEventModel.occurredAt })
      .from(contactReferralEventModel)
      .where(
        and(
          eq(contactReferralEventModel.workspaceId, input.workspaceId),
          eq(contactReferralEventModel.contactId, input.contactId),
          eq(contactReferralEventModel.contactInboxId, input.contactInboxId),
          isNotNull(contactReferralEventModel.adId),
        ),
      )
      .orderBy(desc(contactReferralEventModel.occurredAt))
      .limit(1)
    return row?.occurredAt ?? null
  },

  /**
   * The contact's newest Meta paid-ad touch on this inbox (when it reached us
   * and the ad's own copy), or null when no touch was logged there. Unlike
   * `findLatestAdTouchAt` it does not require an ad id: a Click-to-WhatsApp
   * touch with a click id but no `source_id` is still a paid-ad arrival. Each
   * row is a full snapshot of one touch, so the copy always belongs to the
   * returned time, unlike the merged `ContactInbox.referral`.
   */
  async findLatestMetaAdTouch(
    input: {
      workspaceId: string
      contactId: string
      contactInboxId: string
      /** Defaults to `meta`; a TikTok ad's copy lives under `tiktok`. */
      provider?: "meta" | "tiktok"
    },
    tx: DatabaseClient = db,
  ): Promise<LatestMetaAdTouch | null> {
    const [row] = await tx
      .select({
        occurredAt: contactReferralEventModel.occurredAt,
        sourceUrl: contactReferralEventModel.sourceUrl,
        metadata: contactReferralEventModel.metadata,
      })
      .from(contactReferralEventModel)
      .where(
        and(
          adTouchScope(input.workspaceId),
          eq(contactReferralEventModel.contactId, input.contactId),
          eq(contactReferralEventModel.contactInboxId, input.contactInboxId),
          eq(contactReferralEventModel.provider, input.provider ?? "meta"),
        ),
      )
      // Meta timestamps are whole seconds, so two touches can share one: the
      // later-inserted (time-ordered snowflake id) wins, deterministically.
      .orderBy(
        desc(contactReferralEventModel.occurredAt),
        desc(contactReferralEventModel.id),
      )
      .limit(1)
    return row ?? null
  },
}
