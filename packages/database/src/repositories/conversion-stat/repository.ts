import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  gte,
  inArray,
  lt,
  lte,
  sql,
} from "../../client"
import type { ConversionStatus } from "../../partials/conversion-event"
import { resolvedTimezone } from "../../queries/date-bucket"
import {
  conversionDailyStatModel,
  conversionEventModel,
  conversionStatClaimModel,
  conversionStatDirtyModel,
} from "../../schema"
import type {
  ConversionDailyStatModel,
  ConversionEventModel,
} from "../../types"

/** A workspace-local calendar day, `YYYY-MM-DD`. */
export type ConversionLocalDate = string

export type ConversionDirtyDay = {
  workspaceId: string
  localDate: ConversionLocalDate
}

/**
 * A claimed day with the exact `claimedAt` of its claim (microsecond text, so it
 * round-trips): a release deletes only that claim, never a newer one a later run
 * made of the same day.
 */
export type ConversionClaimedDay = ConversionDirtyDay & { claimedAt: string }

/**
 * Advisory-lock keys. Per workspace-day: `barrier` is held shared by every terminal
 * write and taken exclusively, for an instant, by a recompute; `recompute`
 * serializes recomputes of the same day with each other. Per workspace: `timezone`
 * is held shared by every writer that turns an event time into a local day (it reads
 * the workspace time zone under it) and exclusively by the time zone change.
 */
export const conversionStatDayLockKeys = {
  barrier: (day: ConversionDirtyDay): string =>
    `conversionStat:${day.workspaceId}:${day.localDate}`,
  recompute: (day: ConversionDirtyDay): string =>
    `conversionStatRecompute:${day.workspaceId}:${day.localDate}`,
  timezone: (workspaceId: string): string =>
    `conversionStatTimezone:${workspaceId}`,
} as const

export type RecomputeConversionDayInput = ConversionDirtyDay & {
  timezone: string
}

/** The newest delivery time of the sent production events of one day at one destination. */
export type ConversionDayDelivery = Pick<
  ConversionEventModel,
  "workspaceId" | "channel" | "integrationId"
> & { deliveredAt: Date }

export type ConversionLifetimeCount = {
  destinationKey: string
  status: ConversionStatus
  count: number
}

export type ConversionStatRangeInput = {
  workspaceId: string
  since: ConversionLocalDate
  until: ConversionLocalDate
  /** Only these destinations: omitted = every destination, an empty list = none. */
  destinationKeys?: string[]
}

export type ConversionStatAggregateInput = ConversionStatRangeInput & {
  platform?: ConversionDailyStatModel["platform"]
  event?: string
  source?: ConversionDailyStatModel["source"]
}

/** One day's totals for one combination Overview reports on (destinations summed). */
export type ConversionStatAggregateRow = {
  localDate: ConversionLocalDate
  event: string
  source: ConversionDailyStatModel["source"]
  status: ConversionStatus
  currency: string
  count: number
  valueSum: string
}

/** One Auto send rule's day totals by delivery outcome (destinations, events and currencies summed). */
export type ConversionRuleStatRow = {
  ruleId: string
  status: ConversionStatus
  count: number
}

export type ConversionMonthKey = {
  workspaceId: string
  /** First day of the month, `YYYY-MM-DD`. */
  month: ConversionLocalDate
}

export const conversionStatRepository = {
  /**
   * Takes the shared per-workspace time zone lock until the end of the caller's
   * transaction. A writer takes it BEFORE it reads the workspace time zone and
   * holds it through commit, so the zone it resolved cannot change under it: the
   * change takes the exclusive form (`lockTimezoneExclusive`), waits for every
   * writer in flight, and its range marker is then written before any later
   * writer can read the new zone. Several workspaces are locked in id order.
   */
  async lockTimezoneShared(
    workspaceIds: string[],
    tx: DatabaseClient,
  ): Promise<void> {
    for (const workspaceId of [...new Set(workspaceIds)].sort()) {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${conversionStatDayLockKeys.timezone(workspaceId)}, 0))`,
      )
    }
  },

  /**
   * The exclusive form of `lockTimezoneShared`: the workspace time zone change takes
   * it first in its transaction, before it writes the zone and marks the days.
   */
  async lockTimezoneExclusive(
    workspaceId: string,
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${conversionStatDayLockKeys.timezone(workspaceId)}, 0))`,
    )
  },

  /**
   * Takes the shared per-(workspace, day) lock until the end of the caller's
   * transaction (after `lockTimezoneShared`: the day is computed from the zone it
   * protects). A terminal transaction holds it from before it writes history
   * until it commits, and `recomputeDay` takes the same lock exclusively, so a
   * recompute never reads a day while a terminal write for it is uncommitted:
   * its marker (a `DO NOTHING` that takes no row lock) cannot be lost to a
   * claim that already ran.
   */
  async lockDayShared(
    day: ConversionDirtyDay,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${conversionStatDayLockKeys.barrier(day)}, 0))`,
    )
  },

  /**
   * Marks workspace-days dirty (`ON CONFLICT DO NOTHING`, so a burst into one
   * destination takes no row lock). The caller computes the local day from the
   * workspace time zone; a terminal write also holds `lockDayShared`.
   */
  async markDirty(
    days: ConversionDirtyDay[],
    tx: DatabaseClient = db,
  ): Promise<void> {
    if (days.length === 0) {
      return
    }

    await tx.insert(conversionStatDirtyModel).values(days).onConflictDoNothing()
  },

  /**
   * Marks every day from `from` to `to` (inclusive, `YYYY-MM-DD`) of a workspace
   * dirty in one statement: the rollup then recomputes each of them. For a change
   * that moves events between local days without touching them (the workspace
   * time zone). Like `touchDirty`, `DO UPDATE` row-locks an existing marker until
   * the caller commits, so a concurrent `claimDirty` (`SKIP LOCKED`) cannot take
   * it, recompute the day with the old time zone and leave no marker behind.
   */
  async markRangeDirty(
    input: {
      workspaceId: string
      from: ConversionLocalDate
      to: ConversionLocalDate
    },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx.execute(sql`
      INSERT INTO ${conversionStatDirtyModel} ("workspaceId", "localDate")
      SELECT ${input.workspaceId}::bigint, d::date
      FROM generate_series(${input.from}::date, ${input.to}::date, interval '1 day') AS d
      ON CONFLICT ("workspaceId", "localDate") DO UPDATE SET "markedAt" = now()
    `)
  },

  /**
   * `markDirty` for a bulk writer that cannot hold `lockDayShared` for every
   * day it touches (the history backfill spans thousands of days per batch, more
   * advisory locks than a transaction should take). `DO UPDATE` row-locks an
   * existing marker until commit, so `claimDirty` (`SKIP LOCKED`) leaves it for
   * the next run instead of deleting it before this batch's rows are visible, and
   * a marker deleted by a claim in flight is inserted again.
   */
  async touchDirty(
    days: ConversionDirtyDay[],
    tx: DatabaseClient = db,
  ): Promise<void> {
    if (days.length === 0) {
      return
    }

    await tx
      .insert(conversionStatDirtyModel)
      .values(days)
      .onConflictDoUpdate({
        target: [
          conversionStatDirtyModel.workspaceId,
          conversionStatDirtyModel.localDate,
        ],
        set: { markedAt: sql`now()` },
      })
  },

  /**
   * Takes up to `limit` markers, oldest first, and moves them to
   * `ConversionStatClaim` in this one statement (committed on its own): a marker
   * inserted while the day is being recomputed afterwards is a new row and is
   * never lost, and a claim a dying run leaves behind is found again by
   * `reclaimStale`. `FOR UPDATE SKIP LOCKED` lets concurrent rollups claim
   * disjoint sets. Do not pass an outer transaction: the claim must commit
   * before the recompute starts.
   */
  async claimDirty(
    limit: number,
    tx: DatabaseClient = db,
  ): Promise<ConversionClaimedDay[]> {
    const dirty = conversionStatDirtyModel
    const claim = conversionStatClaimModel
    const result = await tx.execute<ConversionClaimedDay>(sql`
      WITH taken AS (
        DELETE FROM ${dirty}
        WHERE (${dirty.workspaceId}, ${dirty.localDate}) IN (
          SELECT ${dirty.workspaceId}, ${dirty.localDate} FROM ${dirty}
          ORDER BY ${dirty.markedAt} ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        RETURNING ${dirty.workspaceId} AS "workspaceId", ${dirty.localDate} AS "localDate"
      )
      INSERT INTO ${claim} ("workspaceId", "localDate", "claimedAt")
      SELECT "workspaceId", "localDate", now() FROM taken
      ON CONFLICT ("workspaceId", "localDate") DO UPDATE SET "claimedAt" = now()
      RETURNING "workspaceId", "localDate"::text AS "localDate", "claimedAt"::text AS "claimedAt"
    `)

    return result.rows
  },

  /**
   * Deletes the claims of days that were recomputed (or need no recompute), each
   * only if it is still the claim this run made: a run whose lease expired must
   * not delete the newer claim of the run that took the day over.
   */
  async releaseClaims(
    days: ConversionClaimedDay[],
    tx: DatabaseClient = db,
  ): Promise<void> {
    if (days.length === 0) {
      return
    }
    const claim = conversionStatClaimModel
    await tx.execute(sql`
      DELETE FROM ${claim}
      WHERE (${claim.workspaceId}, ${claim.localDate}, ${claim.claimedAt}) IN (
        SELECT d."workspaceId", d."localDate", d."claimedAt"
        FROM jsonb_to_recordset(${JSON.stringify(days)}::jsonb) AS d("workspaceId" bigint, "localDate" date, "claimedAt" timestamptz)
      )
    `)
  },

  /**
   * Marks claimed days dirty again, one statement, for days whose workspace
   * still exists: the join drops a deleted workspace instead of failing the
   * whole insert on its foreign key. Like `markDirty`, an existing marker is
   * left alone.
   */
  async remarkDirty(
    days: ConversionDirtyDay[],
    tx: DatabaseClient = db,
  ): Promise<void> {
    if (days.length === 0) {
      return
    }
    const dirty = conversionStatDirtyModel
    await tx.execute(sql`
      INSERT INTO ${dirty} ("workspaceId", "localDate")
      SELECT d."workspaceId", d."localDate"
      FROM jsonb_to_recordset(${JSON.stringify(days)}::jsonb) AS d("workspaceId" bigint, "localDate" date)
      INNER JOIN "Workspace" w ON w."id" = d."workspaceId"
      ON CONFLICT DO NOTHING
    `)
  },

  /**
   * Moves up to `limit` claims older than `claimedBefore` (a run that died
   * before finishing them) back to `ConversionStatDirty` and deletes them, in
   * one statement. Returns how many were moved.
   */
  async reclaimStale(
    input: { claimedBefore: Date; limit: number },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const claim = conversionStatClaimModel
    const dirty = conversionStatDirtyModel
    const result = await tx.execute<{ workspaceId: string }>(sql`
      WITH stale AS (
        DELETE FROM ${claim}
        WHERE ctid IN (
          SELECT ctid FROM ${claim}
          WHERE ${claim.claimedAt} < ${input.claimedBefore}
          LIMIT ${input.limit}
          FOR UPDATE SKIP LOCKED
        )
        RETURNING ${claim.workspaceId} AS "workspaceId", ${claim.localDate} AS "localDate"
      ), moved AS (
        INSERT INTO ${dirty} ("workspaceId", "localDate")
        SELECT s."workspaceId", s."localDate" FROM stale s
        INNER JOIN "Workspace" w ON w."id" = s."workspaceId"
        ON CONFLICT DO NOTHING
      )
      SELECT "workspaceId" FROM stale
    `)

    return result.rows.length
  },

  /**
   * Replaces the day's rows with totals recomputed in full from
   * `ConversionEvent` (never an increment, so a retry or a status change stays
   * exact). One workspace, one day: bounded by `(workspaceId, occurredAt)`.
   * Only for days inside the raw retention; an older day has no raw rows left.
   * Never pass an outer transaction: the barrier must commit on its own.
   */
  async recomputeDay(
    input: RecomputeConversionDayInput,
    client: DatabaseClient = db,
  ): Promise<void> {
    const zone = resolvedTimezone(input.timezone)
    const event = conversionEventModel

    // Barrier: wait for every in-flight terminal write of this day (each holds
    // the shared lock until commit) and release at once, so the exclusive request
    // never queues new terminal writes behind the whole recompute. A write that
    // starts afterwards finds the claimed marker gone and inserts a fresh one, so
    // the next rollup covers it. Call this only after `claimDirty`.
    await client.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${conversionStatDayLockKeys.barrier(input)}, 0))`,
      )
    })

    await client.transaction(async (tx) => {
      // Recomputes of one day run one at a time; each reads in its own new
      // READ COMMITTED statement, after the barrier.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${conversionStatDayLockKeys.recompute(input)}, 0))`,
      )
      await tx
        .delete(conversionDailyStatModel)
        .where(
          and(
            eq(conversionDailyStatModel.workspaceId, input.workspaceId),
            eq(conversionDailyStatModel.period, "day"),
            eq(conversionDailyStatModel.localDate, input.localDate),
          ),
        )
      await tx.insert(conversionDailyStatModel).select(
        tx
          .select({
            workspaceId: event.workspaceId,
            period: sql<"day">`'day'::"conversionStatPeriod"`.as("period"),
            localDate: sql<string>`${input.localDate}::date`.as("localDate"),
            destinationKey: event.destinationKey,
            platform: event.platform,
            event: event.event,
            source: event.source,
            status: event.status,
            currency: sql<string>`COALESCE(${event.currency}, '')`.as(
              "currency",
            ),
            ruleId: sql<string>`COALESCE(${event.ruleId}, 0)`.as("ruleId"),
            count: sql<number>`count(*)::bigint`.as("count"),
            valueSum: sql<string>`COALESCE(SUM(${event.value}), 0)`.as(
              "valueSum",
            ),
          })
          .from(event)
          .where(
            and(
              eq(event.workspaceId, input.workspaceId),
              // A send that carried a test code is not a conversion report:
              // the stats have no test dimension, so they leave it out.
              eq(event.isTest, false),
              sql`${event.occurredAt} >= (${input.localDate}::date)::timestamp AT TIME ZONE ${zone}`,
              sql`${event.occurredAt} < ((${input.localDate}::date + 1))::timestamp AT TIME ZONE ${zone}`,
            ),
          )
          .groupBy(
            event.workspaceId,
            event.destinationKey,
            event.platform,
            event.event,
            event.source,
            event.status,
            sql`COALESCE(${event.currency}, '')`,
            sql`COALESCE(${event.ruleId}, 0)`,
          ),
      )
    })
  },

  /**
   * The newest delivery time (`COALESCE(sentAt, recordedAt)`) per destination
   * among the `sent`, non-test events of one workspace-day, in the same window as
   * `recomputeDay`: one row per destination, which the caller turns into "last
   * sent" values.
   * The window is by `occurredAt` and the time is the delivery time, so a late
   * delivery of a day's event is still found. Read-only; no lock.
   */
  async listDeliveriesOfDay(
    input: RecomputeConversionDayInput,
    client: DatabaseClient = db,
  ): Promise<ConversionDayDelivery[]> {
    const zone = resolvedTimezone(input.timezone)
    const event = conversionEventModel
    const rows = await client
      .select({
        workspaceId: event.workspaceId,
        channel: event.channel,
        integrationId: event.integrationId,
        deliveredAt:
          sql<Date>`max(COALESCE(${event.sentAt}, ${event.recordedAt}))`.mapWith(
            event.recordedAt,
          ),
      })
      .from(event)
      .where(
        and(
          eq(event.workspaceId, input.workspaceId),
          sql`${event.integrationId} IS NOT NULL`,
          eq(event.status, "sent"),
          eq(event.isTest, false),
          sql`${event.occurredAt} >= (${input.localDate}::date)::timestamp AT TIME ZONE ${zone}`,
          sql`${event.occurredAt} < ((${input.localDate}::date + 1))::timestamp AT TIME ZONE ${zone}`,
        ),
      )
      .groupBy(event.workspaceId, event.channel, event.integrationId)
    return rows
  },

  /** Lifetime counts per destination and status (day and month rows together). */
  async sumByDestination(
    input: { workspaceId: string; destinationKeys: string[] },
    tx: DatabaseClient = db,
  ): Promise<ConversionLifetimeCount[]> {
    if (input.destinationKeys.length === 0) {
      return []
    }
    const rows = await tx
      .select({
        destinationKey: conversionDailyStatModel.destinationKey,
        status: conversionDailyStatModel.status,
        count: sql<number>`SUM(${conversionDailyStatModel.count})::bigint`,
      })
      .from(conversionDailyStatModel)
      .where(
        and(
          eq(conversionDailyStatModel.workspaceId, input.workspaceId),
          inArray(
            conversionDailyStatModel.destinationKey,
            input.destinationKeys,
          ),
        ),
      )
      .groupBy(
        conversionDailyStatModel.destinationKey,
        conversionDailyStatModel.status,
      )

    return rows.map((row) => ({ ...row, count: Number(row.count) }))
  },

  /**
   * Day rows of a local-date range summed over destinations, by day, event,
   * source, status and currency: the rows are bounded by days times the
   * combinations that occurred, however many destinations the workspace has.
   * Month rows are left out (a range is at most the raw retention, which is
   * never inside a folded month).
   */
  async aggregateRange(
    input: ConversionStatAggregateInput,
    tx: DatabaseClient = db,
  ): Promise<ConversionStatAggregateRow[]> {
    const stat = conversionDailyStatModel
    const rows = await tx
      .select({
        localDate: sql<string>`${stat.localDate}::text`,
        event: stat.event,
        source: stat.source,
        status: stat.status,
        currency: stat.currency,
        count: sql<number>`SUM(${stat.count})::bigint`,
        valueSum: sql<string>`SUM(${stat.valueSum})`,
      })
      .from(stat)
      .where(
        and(
          eq(stat.workspaceId, input.workspaceId),
          eq(stat.period, "day"),
          gte(stat.localDate, input.since),
          lte(stat.localDate, input.until),
          input.destinationKeys
            ? inArray(stat.destinationKey, input.destinationKeys)
            : undefined,
          input.platform ? eq(stat.platform, input.platform) : undefined,
          input.event ? eq(stat.event, input.event) : undefined,
          input.source ? eq(stat.source, input.source) : undefined,
        ),
      )
      .groupBy(
        stat.localDate,
        stat.event,
        stat.source,
        stat.status,
        stat.currency,
      )
      .orderBy(asc(stat.localDate))

    return rows.map((row) => ({ ...row, count: Number(row.count) }))
  },

  /**
   * Day rows of a local-date range of the given Auto send rules, summed by rule
   * and outcome: bounded by the rules times the five outcomes, however many
   * events or destinations there are. Rows of no rule (`ruleId` 0) are never
   * read.
   */
  async aggregateByRule(
    input: {
      workspaceId: string
      since: ConversionLocalDate
      until: ConversionLocalDate
      ruleIds: string[]
    },
    tx: DatabaseClient = db,
  ): Promise<ConversionRuleStatRow[]> {
    if (input.ruleIds.length === 0) {
      return []
    }
    const stat = conversionDailyStatModel
    const rows = await tx
      .select({
        ruleId: stat.ruleId,
        status: stat.status,
        count: sql<number>`SUM(${stat.count})::bigint`,
      })
      .from(stat)
      .where(
        and(
          eq(stat.workspaceId, input.workspaceId),
          eq(stat.period, "day"),
          gte(stat.localDate, input.since),
          lte(stat.localDate, input.until),
          inArray(stat.ruleId, input.ruleIds),
        ),
      )
      .groupBy(stat.ruleId, stat.status)

    return rows.map((row) => ({ ...row, count: Number(row.count) }))
  },

  /**
   * The oldest month (first day, `YYYY-MM-DD`) that still has day rows before
   * `beforeLocalDate` (pass a first-of-month so only whole months fold), or null.
   * One probe of the `(period, localDate)` index.
   */
  async findOldestFoldableMonth(
    input: { beforeLocalDate: ConversionLocalDate },
    tx: DatabaseClient = db,
  ): Promise<ConversionLocalDate | null> {
    const stat = conversionDailyStatModel
    const [row] = await tx
      .select({
        month: sql<
          string | null
        >`date_trunc('month', min(${stat.localDate}))::date::text`,
      })
      .from(stat)
      .where(
        and(eq(stat.period, "day"), lt(stat.localDate, input.beforeLocalDate)),
      )

    return row?.month ?? null
  },

  /**
   * The workspaces that have day rows in `month`: a range read of the
   * `(period, localDate)` index over that one month, not of every foldable row.
   */
  async listMonthWorkspaces(
    input: { month: ConversionLocalDate },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const stat = conversionDailyStatModel
    const rows = await tx
      .selectDistinct({ workspaceId: stat.workspaceId })
      .from(stat)
      .where(
        and(
          eq(stat.period, "day"),
          gte(stat.localDate, input.month),
          sql`${stat.localDate} < (${input.month}::date + interval '1 month')`,
        ),
      )
      .orderBy(stat.workspaceId)

    return rows.map((row) => row.workspaceId)
  },

  /**
   * Folds one workspace-month's day rows into `month` rows in one transaction
   * and deletes them. Idempotent: the day rows are consumed, and a month row
   * that already exists is added to, so a rerun finds nothing to fold.
   */
  async foldMonth(
    input: ConversionMonthKey,
    client: DatabaseClient = db,
  ): Promise<void> {
    const stat = conversionDailyStatModel

    await client.transaction(async (tx) => {
      // Two overlapping folds of one workspace-month would each read the day
      // rows and both add them to the month row. Serialized, the second finds
      // the days consumed.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`conversionStatFold:${input.workspaceId}:${input.month}`}, 0))`,
      )
      const days = and(
        eq(stat.workspaceId, input.workspaceId),
        eq(stat.period, "day"),
        gte(stat.localDate, input.month),
        sql`${stat.localDate} < (${input.month}::date + interval '1 month')`,
      )
      await tx
        .insert(stat)
        .select(
          tx
            .select({
              workspaceId: stat.workspaceId,
              period: sql<"month">`'month'::"conversionStatPeriod"`.as(
                "period",
              ),
              localDate: sql<string>`${input.month}::date`.as("localDate"),
              destinationKey: stat.destinationKey,
              platform: stat.platform,
              event: stat.event,
              source: stat.source,
              status: stat.status,
              currency: stat.currency,
              ruleId: stat.ruleId,
              count: sql<number>`SUM(${stat.count})::bigint`.as("count"),
              valueSum: sql<string>`SUM(${stat.valueSum})`.as("valueSum"),
            })
            .from(stat)
            .where(days)
            .groupBy(
              stat.workspaceId,
              stat.destinationKey,
              stat.platform,
              stat.event,
              stat.source,
              stat.status,
              stat.currency,
              stat.ruleId,
            ),
        )
        .onConflictDoUpdate({
          target: [
            stat.workspaceId,
            stat.period,
            stat.localDate,
            stat.destinationKey,
            stat.platform,
            stat.event,
            stat.source,
            stat.status,
            stat.currency,
            stat.ruleId,
          ],
          set: {
            count: sql`${stat.count} + excluded."count"`,
            valueSum: sql`${stat.valueSum} + excluded."valueSum"`,
            updatedAt: sql`now()`,
          },
        })
      await tx.delete(stat).where(days)
    })
  },

  /** Deletes up to `limit` rows older than `beforeLocalDate` (the 10-year retention). */
  async deleteOlderThan(
    input: { beforeLocalDate: ConversionLocalDate; limit: number },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const stat = conversionDailyStatModel
    const result = await tx.execute<Record<string, unknown>>(sql`
      DELETE FROM ${stat}
      WHERE ctid IN (
        SELECT ctid FROM ${stat}
        WHERE ${stat.localDate} < ${input.beforeLocalDate}::date
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
    `)

    return result.rowCount ?? 0
  },
}
