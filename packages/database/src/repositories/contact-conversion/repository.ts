import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  gt,
  inArray,
  sql,
} from "../../client"
import {
  buildSummaryEventPredicate,
  type CtwaSegmentPredicateInput,
} from "../../queries/contact-filter/ctwa-retarget"
import {
  adsConversionEventModel,
  contactConversionModel,
  contactInboxModel,
  contactModel,
} from "../../schema"

export type ContactSegmentInput = Omit<CtwaSegmentPredicateInput, "segment"> & {
  segment: "leads" | "purchases"
  workspaceId: string
  /** Contact id of the last row of the previous page. */
  afterId?: string
  limit: number
}

/** One contact of a segment page. `id` is the contact id, the keyset. */
export type ContactSegmentRow = {
  id: string
  contactId: string
  contactName: string | null
  phoneNumber: string | null
  email: string | null
}

/** Integration of an Auto send row: the one foreign key its channel fills. */
// A function, not a constant: a `sql` tag evaluated at import time breaks the
// suites that mock the client module.
const eventIntegrationId = () =>
  sql`COALESCE(e."integrationWhatsappId", e."integrationMessengerId", e."integrationInstagramId")`

/** The summary rows of `AdsConversionEvent` rows, joined to their contact; the conflict target makes every insert idempotent. */
const insertFromAdsEvents = (where: ReturnType<typeof sql>) => sql`
  INSERT INTO ${contactConversionModel}
    ("workspaceId", "contactId", "eventType", "adId", "channel", "integrationId", "occurredDate")
  SELECT DISTINCT e."workspaceId", c."id", e."eventType"::text, COALESCE(e."adId", ''),
    e."channel"::text, ${eventIntegrationId()}, (e."occurredAt" AT TIME ZONE 'UTC')::date
  FROM ${adsConversionEventModel} e
  JOIN ${contactInboxModel} ci ON ci."id" = e."contactInboxId"
  JOIN ${contactModel} c ON c."id" = ci."contactId" AND c."workspaceId" = e."workspaceId"
  WHERE ${where}
  ORDER BY 2, 3, 4, 5, 6, 7
  ON CONFLICT DO NOTHING
`

/** The backfill of one batch of working rows, by id (every status, any age). */
async function recordAdsEventsByIds(
  ids: string[],
  tx: DatabaseClient = db,
): Promise<void> {
  if (ids.length === 0) {
    return
  }
  await tx.execute<Record<string, unknown>>(
    insertFromAdsEvents(
      sql`e."id" = ANY(ARRAY[${sql.join(
        ids.map((id) => sql`${id}::bigint`),
        sql`, `,
      )}])`,
    ),
  )
}

/**
 * The ids of one page of a segment (one extra to tell whether another page
 * follows), from the summary's own primary key in contact order. Exported with
 * `contactsByIdsQuery` so a test can EXPLAIN the very statements the repository
 * runs.
 */
export const contactSegmentIdsQuery = (
  input: ContactSegmentInput,
  tx: DatabaseClient,
) => {
  const summary = contactConversionModel

  return tx
    .selectDistinct({ contactId: summary.contactId })
    .from(summary)
    .where(
      and(
        eq(summary.workspaceId, input.workspaceId),
        input.afterId ? gt(summary.contactId, input.afterId) : undefined,
        buildSummaryEventPredicate(input),
      ),
    )
    .orderBy(asc(summary.contactId))
    .limit(input.limit + 1)
}

/** The contacts of a page, by primary key. */
export const contactsByIdsQuery = (
  workspaceId: string,
  ids: string[],
  tx: DatabaseClient,
) =>
  tx
    .select({
      id: contactModel.id,
      contactId: contactModel.id,
      contactName: contactModel.fullName,
      phoneNumber: contactModel.phoneNumber,
      email: contactModel.email,
    })
    .from(contactModel)
    .where(
      and(
        eq(contactModel.workspaceId, workspaceId),
        inArray(contactModel.id, ids),
      ),
    )
    .orderBy(asc(contactModel.id))

export const contactConversionRepository = {
  /**
   * One page of the contacts with a matching Auto send conversion, by contact id:
   * the same rows the `ctwaRetarget` contact filter selects (the same
   * predicate), with no age limit and no event history read. It is driven from
   * the summary's own primary key (`workspaceId`, `contactId`, ...), which is
   * already in contact order, and joins `Contact` by primary key only for the
   * page's contacts: walking `Contact` by id would read other workspaces' rows.
   */
  async listContactsBySegment(
    input: ContactSegmentInput,
    tx: DatabaseClient = db,
  ): Promise<{ rows: ContactSegmentRow[]; hasMore: boolean }> {
    const matched = await contactSegmentIdsQuery(input, tx)
    const hasMore = matched.length > input.limit
    const pageIds = matched.slice(0, input.limit).map((row) => row.contactId)
    if (pageIds.length === 0) {
      return { rows: [], hasMore }
    }

    return {
      rows: await contactsByIdsQuery(input.workspaceId, pageIds, tx),
      hasMore,
    }
  },

  recordAdsEventsByIds,

  /**
   * The backfill's final pass: working rows with an id from `fromId` on (rows
   * created since a point in time: ids are time-ordered, so this is a primary-key
   * range) that a pre-deploy pod may have inserted without a summary row, by id
   * after `afterId` up to the fixed `upToId` (rows created later are written with
   * their summary row by current code). Returns the id of the last row scanned, or
   * null when there are no more.
   */
  async recordAdsEventsFromId(
    input: {
      fromId: string
      afterId: string | null
      upToId: string
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<string | null> {
    const ids = await tx.execute<{ id: string }>(sql`
      SELECT e."id"::text AS "id" FROM ${adsConversionEventModel} e
      WHERE e."id" >= ${input.fromId}::bigint
        AND e."id" <= ${input.upToId}::bigint
        ${input.afterId ? sql`AND e."id" > ${input.afterId}::bigint` : sql``}
      ORDER BY e."id" LIMIT ${input.limit}
    `)
    const scanned = ids.rows.map((row) => row.id)
    await recordAdsEventsByIds(scanned, tx)

    return scanned.at(-1) ?? null
  },
}
