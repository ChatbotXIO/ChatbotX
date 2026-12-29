import { createId } from "@chatbotx.io/utils"
import { type DatabaseClient, db, type SQL, sql } from "../../client"
import type {
  AdsLeadSignalDestinationTarget,
  AdsLeadSignalReason,
  AdsLeadSignalStage,
  AdsLeadSignalStageChoices,
  AdsLeadSignalState,
} from "../../partials/ads-lead"
import { ERASED_CLICK_ID, ERASED_EVENT_ERROR } from "../../partials/google-ads"

export type AdsLeadSignalDestinationRecord = {
  id: string
  workspaceId: string
  network: string
  adAccountId: string
  stages: AdsLeadSignalStageChoices
  updatedAt: Date
}

export type AdsLeadSignalRecord = {
  id: string
  workspaceId: string
  leadId: string
  network: string
  adAccountId: string
  stage: AdsLeadSignalStage
  state: AdsLeadSignalState
  reason: AdsLeadSignalReason | null
  statusVersion: number
  nextAttemptAt: Date
  attempts: number
  eventTime: Date
  value: string | null
  currency: string | null
  destination: AdsLeadSignalDestinationTarget | null
  clickId: string | null
  deliveryRef: string | null
  sentAt: Date | null
  createdAt: Date
}

const signalColumns = () => sql`
  signal."id"::text AS "id", signal."workspaceId"::text AS "workspaceId", signal."leadId"::text AS "leadId",
  signal."network", signal."adAccountId", signal."stage", signal."state", signal."reason",
  signal."statusVersion", signal."nextAttemptAt", signal."attempts", signal."eventTime",
  signal."value"::text AS "value", signal."currency", signal."destination", signal."clickId",
  signal."deliveryRef"::text AS "deliveryRef", signal."sentAt", signal."createdAt"`

/** A signal a sender may take: waiting out its hold, or retrying after a temporary failure. */
const dueCondition = (now: Date): SQL => sql`
  signal."state" IN ('pending', 'claimed') AND signal."nextAttemptAt" <= ${now}`

/** What a sender needs to know about the lead of a signal it holds. */
export type LockedDueSignal = AdsLeadSignalRecord & {
  leadErased: boolean
  leadIsTest: boolean
  leadSubmittedAt: Date | null
  leadReceivedAt: Date | null
  leadContactId: string | null
}

export type NewAdsLeadSignal = {
  workspaceId: string
  leadId: string
  network: string
  adAccountId: string
  stage: AdsLeadSignalStage
  state: "pending"
  reason: AdsLeadSignalReason | null
  statusVersion: number
  nextAttemptAt: Date
  eventTime: Date
  value: string | null
  currency: string | null
  destination: AdsLeadSignalDestinationTarget | null
  clickId: string | null
}

export {
  ERASED_CLICK_ID,
  ERASED_EVENT_ERROR,
} from "../../partials/google-ads"

export const adsLeadSignalRepository = {
  /** The facts of a lead the signal operations need; no lock. */
  async findLeadFacts(input: { workspaceId: string; leadId: string }): Promise<{
    network: string
    source: string
    erased: boolean
    adAccountId: string | null
    clickId: string | null
  } | null> {
    const result = await db.execute<{
      network: string
      source: string
      erased: boolean
      adAccountId: string | null
      clickId: string | null
    }>(sql`
      SELECT "network", "source", ("erasedAt" IS NOT NULL) AS "erased",
        "route"->>'pageId' AS "adAccountId", "clickId"
      FROM "FacebookLeadAdsLead"
      WHERE "id" = ${input.leadId}::bigint AND "workspaceId" = ${input.workspaceId}::bigint
    `)
    return result.rows[0] ?? null
  },

  /** The click id of the newest lead of an ad account that has one (a test lead counts: it is only used to check a setup). */
  async findLatestClickId(input: {
    workspaceId: string
    network: string
    adAccountId: string
  }): Promise<string | null> {
    const result = await db.execute<{ clickId: string }>(sql`
      SELECT "clickId" FROM "FacebookLeadAdsLead"
      WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${input.network}
        AND "route"->>'pageId' = ${input.adAccountId} AND "clickId" IS NOT NULL AND "erasedAt" IS NULL
      ORDER BY "createdAt" DESC LIMIT 1
    `)
    return result.rows[0]?.clickId ?? null
  },

  async listDestinations(
    workspaceId: string,
  ): Promise<AdsLeadSignalDestinationRecord[]> {
    const result = await db.execute<AdsLeadSignalDestinationRecord>(sql`
      SELECT "id"::text AS "id", "workspaceId"::text AS "workspaceId", "network", "adAccountId", "stages", "updatedAt"
      FROM "AdsLeadSignalDestination"
      WHERE "workspaceId" = ${workspaceId}::bigint
      ORDER BY "network", "adAccountId"
    `)
    return result.rows
  },

  /**
   * `lock: "share"` holds the row until the transaction ends: a signal is made under it, and a
   * change of the destination (which takes the row exclusively) waits for that signal, then
   * takes it back if the stage was dropped.
   */
  async findDestination(
    input: {
      workspaceId: string
      network: string
      adAccountId: string
      lock?: "share"
    },
    tx: DatabaseClient = db,
  ): Promise<AdsLeadSignalDestinationRecord | null> {
    const result = await tx.execute<AdsLeadSignalDestinationRecord>(sql`
      SELECT "id"::text AS "id", "workspaceId"::text AS "workspaceId", "network", "adAccountId", "stages", "updatedAt"
      FROM "AdsLeadSignalDestination"
      WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${input.network}
        AND "adAccountId" = ${input.adAccountId}
      ${input.lock === "share" ? sql`FOR SHARE` : sql``}
    `)
    return result.rows[0] ?? null
  },

  /**
   * Sets the stages of one ad account (an empty set removes the row) and, in the same
   * transaction, takes back the waiting signals of the stages that were dropped. The row is locked
   * first, so a signal being made under the old setting is either seen and taken back, or made
   * after this commits and sees the new setting.
   */
  async setDestination(input: {
    workspaceId: string
    network: string
    adAccountId: string
    stages: AdsLeadSignalStageChoices
    updatedByUserId: string | null
  }): Promise<void> {
    await db.transaction(async (tx) => {
      const previous = await tx.execute<{
        stages: AdsLeadSignalStageChoices
      }>(sql`
        SELECT "stages" FROM "AdsLeadSignalDestination"
        WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${input.network}
          AND "adAccountId" = ${input.adAccountId}
        FOR UPDATE
      `)
      if (Object.keys(input.stages).length === 0) {
        await tx.execute(sql`
          DELETE FROM "AdsLeadSignalDestination"
          WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${input.network}
            AND "adAccountId" = ${input.adAccountId}
        `)
      } else {
        await tx.execute(sql`
          INSERT INTO "AdsLeadSignalDestination" ("id", "workspaceId", "network", "adAccountId", "stages", "updatedByUserId")
          VALUES (${createId()}::bigint, ${input.workspaceId}::bigint, ${input.network}, ${input.adAccountId},
            ${JSON.stringify(input.stages)}::jsonb, ${input.updatedByUserId}::bigint)
          ON CONFLICT ("workspaceId", "network", "adAccountId")
          DO UPDATE SET "stages" = EXCLUDED."stages", "updatedByUserId" = EXCLUDED."updatedByUserId", "updatedAt" = now()
        `)
      }
      const dropped = (
        Object.keys(previous.rows[0]?.stages ?? {}) as AdsLeadSignalStage[]
      ).filter((stage) => !input.stages[stage])
      if (dropped.length > 0) {
        await tx.execute(sql`
          UPDATE "AdsLeadSignal"
          SET "state" = 'cancelled', "updatedAt" = now()
          WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${input.network}
            AND "adAccountId" = ${input.adAccountId} AND "state" = 'pending'
            AND "stage" IN (${sql.join(
              dropped.map((stage) => sql`${stage}`),
              sql`, `,
            )})
        `)
      }
    })
  },

  /** Writes one signal; false when the lead already holds that stage (once-ever). */
  async insert(input: NewAdsLeadSignal, tx: DatabaseClient): Promise<boolean> {
    const result = await tx.execute<{ id: string }>(sql`
      INSERT INTO "AdsLeadSignal" ("id", "workspaceId", "leadId", "network", "adAccountId", "stage", "state",
        "reason", "statusVersion", "nextAttemptAt", "eventTime", "value", "currency", "destination", "clickId")
      VALUES (${createId()}::bigint, ${input.workspaceId}::bigint, ${input.leadId}::bigint, ${input.network},
        ${input.adAccountId}, ${input.stage}, ${input.state}, ${input.reason}, ${input.statusVersion},
        ${input.nextAttemptAt}, ${input.eventTime}, ${input.value}::numeric, ${input.currency},
        ${input.destination ? JSON.stringify(input.destination) : null}::jsonb, ${input.clickId})
      ON CONFLICT ("leadId", "stage") WHERE "state" <> 'cancelled' DO NOTHING
      RETURNING "id"::text AS "id"
    `)
    return result.rows.length > 0
  },

  /** Cancels the signals of these stages that are still waiting out their hold: the status change was undone. */
  async cancelPending(
    input: { leadId: string; stages: AdsLeadSignalStage[] },
    tx: DatabaseClient,
  ): Promise<number> {
    if (input.stages.length === 0) {
      return 0
    }
    const result = await tx.execute<{ id: string }>(sql`
      UPDATE "AdsLeadSignal"
      SET "state" = 'cancelled', "updatedAt" = now()
      WHERE "leadId" = ${input.leadId}::bigint AND "state" = 'pending'
        AND "stage" IN (${sql.join(
          input.stages.map((stage) => sql`${stage}`),
          sql`, `,
        )})
      RETURNING "id"::text AS "id"
    `)
    return result.rows.length
  },

  /** Signals of a workspace, newest first, optionally of one lead; the cursor is the last id of the page before. */
  async list(input: {
    workspaceId: string
    leadId?: string
    states?: AdsLeadSignalState[]
    limit: number
    cursor?: string
  }): Promise<{ rows: AdsLeadSignalRecord[]; next: string | null }> {
    const filters: SQL[] = [
      sql`signal."workspaceId" = ${input.workspaceId}::bigint`,
    ]
    if (input.leadId) {
      filters.push(sql`signal."leadId" = ${input.leadId}::bigint`)
    }
    if (input.states && input.states.length > 0) {
      filters.push(
        sql`signal."state" IN (${sql.join(
          input.states.map((state) => sql`${state}`),
          sql`, `,
        )})`,
      )
    }
    if (input.cursor) {
      filters.push(sql`signal."id" < ${input.cursor}::bigint`)
    }
    const result = await db.execute<AdsLeadSignalRecord>(sql`
      SELECT ${signalColumns()} FROM "AdsLeadSignal" AS signal
      WHERE ${sql.join(filters, sql` AND `)}
      ORDER BY signal."id" DESC LIMIT ${input.limit + 1}
    `)
    const rows = result.rows.slice(0, input.limit)
    const last = rows.at(-1)
    return {
      rows,
      next: result.rows.length > input.limit && last ? last.id : null,
    }
  },

  async findOne(
    input: { workspaceId: string; signalId: string },
    tx: DatabaseClient = db,
  ): Promise<AdsLeadSignalRecord | null> {
    const result = await tx.execute<AdsLeadSignalRecord>(sql`
      SELECT ${signalColumns()} FROM "AdsLeadSignal" AS signal
      WHERE signal."id" = ${input.signalId}::bigint AND signal."workspaceId" = ${input.workspaceId}::bigint
    `)
    return result.rows[0] ?? null
  },

  /** The ad accounts that have a signal a sender may take now. */
  async listDueDestinations(input: {
    now: Date
    limit: number
  }): Promise<{ workspaceId: string; network: string; adAccountId: string }[]> {
    const result = await db.execute<{
      workspaceId: string
      network: string
      adAccountId: string
    }>(sql`
      SELECT signal."workspaceId"::text AS "workspaceId", signal."network", signal."adAccountId"
      FROM "AdsLeadSignal" AS signal
      WHERE ${dueCondition(input.now)}
      GROUP BY signal."workspaceId", signal."network", signal."adAccountId"
      ORDER BY min(signal."nextAttemptAt"), signal."workspaceId"
      LIMIT ${input.limit}
    `)
    return result.rows
  },

  /** The oldest signals of one ad account a sender may take now. */
  async listDueIds(input: {
    workspaceId: string
    network: string
    adAccountId: string
    now: Date
    limit: number
  }): Promise<string[]> {
    const result = await db.execute<{ id: string }>(sql`
      SELECT signal."id"::text AS "id" FROM "AdsLeadSignal" AS signal
      WHERE signal."workspaceId" = ${input.workspaceId}::bigint AND signal."network" = ${input.network}
        AND signal."adAccountId" = ${input.adAccountId} AND ${dueCondition(input.now)}
      ORDER BY signal."nextAttemptAt", signal."id" LIMIT ${input.limit}
    `)
    return result.rows.map(({ id }) => id)
  },

  /** Puts the due signals of one ad account back to a later time (its workspace is frozen), so they do not crowd out the others. */
  async postponeDue(input: {
    workspaceId: string
    network: string
    adAccountId: string
    now: Date
    until: Date
  }): Promise<void> {
    await db.execute(sql`
      UPDATE "AdsLeadSignal" AS signal
      SET "nextAttemptAt" = ${input.until}, "updatedAt" = now()
      WHERE signal."workspaceId" = ${input.workspaceId}::bigint AND signal."network" = ${input.network}
        AND signal."adAccountId" = ${input.adAccountId} AND ${dueCondition(input.now)}
    `)
  },

  /**
   * Locks one signal if a sender may still take it (another sender holding it skips it), with
   * the facts of its lead. The lead row is share-locked first (the order a status change and an
   * erasure also take: lead, then signal), so an erasure that races the hand-off either
   * finishes before it, or waits and then scrubs what the hand-off made.
   */
  async lockDue(
    input: { id: string; now: Date },
    tx: DatabaseClient,
  ): Promise<LockedDueSignal | null> {
    await tx.execute(sql`
      SELECT 1 FROM "FacebookLeadAdsLead" AS lead
      WHERE lead."id" = (SELECT "leadId" FROM "AdsLeadSignal" WHERE "id" = ${input.id}::bigint)
      FOR SHARE
    `)
    const result = await tx.execute<LockedDueSignal>(sql`
      SELECT ${signalColumns()},
        (lead."erasedAt" IS NOT NULL) AS "leadErased", lead."isTest" AS "leadIsTest",
        lead."submittedAt" AS "leadSubmittedAt", lead."receivedAt" AS "leadReceivedAt",
        lead."contactId"::text AS "leadContactId"
      FROM "AdsLeadSignal" AS signal
      JOIN "FacebookLeadAdsLead" AS lead ON lead."id" = signal."leadId"
      WHERE signal."id" = ${input.id}::bigint AND ${dueCondition(input.now)}
      FOR UPDATE OF signal SKIP LOCKED
    `)
    return result.rows[0] ?? null
  },

  /**
   * Ends the attempt of a signal the caller holds locked: the stage is used up from here, so the
   * signal is never cancelled again. `handedOff` records the network's own record in the same
   * transaction that made it.
   */
  async conclude(
    input: {
      id: string
      state: Extract<
        AdsLeadSignalState,
        "handedOff" | "failed" | "skipped" | "expired"
      >
      reason?: string | null
      deliveryRef?: string | null
      nextCheckAt?: Date
    },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.execute(sql`
      UPDATE "AdsLeadSignal"
      SET "state" = ${input.state}, "reason" = ${input.reason ?? null},
          "deliveryRef" = COALESCE(${input.deliveryRef ?? null}::bigint, "deliveryRef"),
          "nextAttemptAt" = COALESCE(${input.nextCheckAt ?? null}::timestamptz, "nextAttemptAt"),
          "attempts" = "attempts" + 1, "updatedAt" = now()
      WHERE "id" = ${input.id}::bigint
    `)
  },

  /** A failure that is not the signal's fault: the stage is used up, and the next try comes after a growing, jittered wait (5 s doubling to 1 h). */
  async backoffAfterError(
    input: { id: string; now: Date; reason: string },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.execute(sql`
      UPDATE "AdsLeadSignal"
      SET "state" = 'claimed', "reason" = ${input.reason}, "attempts" = "attempts" + 1,
          "nextAttemptAt" = ${input.now}::timestamptz
            + make_interval(secs => LEAST(3600, 5 * POWER(2, LEAST("attempts", 20))) * (0.75 + random() * 0.25)),
          "updatedAt" = now()
      WHERE "id" = ${input.id}::bigint AND "state" IN ('pending', 'claimed')
    `)
  },

  /** A closed admission: the signal is not used up, it is only asked again later. */
  async postpone(
    input: { id: string; nextAttemptAt: Date; reason: string },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.execute(sql`
      UPDATE "AdsLeadSignal"
      SET "reason" = ${input.reason}, "nextAttemptAt" = ${input.nextAttemptAt}, "updatedAt" = now()
      WHERE "id" = ${input.id}::bigint
    `)
  },

  /** Handed-off signals whose time to look at the network's own record has come, with that record's status. */
  async listHandedOffToSettle(input: { now: Date; limit: number }): Promise<
    {
      id: string
      workspaceId: string
      eventStatus: string | null
      eventError: string | null
    }[]
  > {
    const result = await db.execute<{
      id: string
      workspaceId: string
      eventStatus: string | null
      eventError: string | null
    }>(sql`
      SELECT signal."id"::text AS "id", signal."workspaceId"::text AS "workspaceId",
        event."status"::text AS "eventStatus", event."error" AS "eventError"
      FROM "AdsLeadSignal" AS signal
      LEFT JOIN "GoogleAdsConversionEvent" AS event ON event."id" = signal."deliveryRef"
      WHERE (signal."state" = 'handedOff' AND signal."nextAttemptAt" <= ${input.now})
        -- A failed signal whose record was retried from the Conversions screen is moving again.
        OR (signal."state" = 'failed' AND signal."deliveryRef" IS NOT NULL
          AND event."status" NOT IN ('failed', 'skipped_no_account', 'skipped_expired'))
      ORDER BY signal."nextAttemptAt" LIMIT ${input.limit}
    `)
    return result.rows
  },

  /** Moves a handed-off signal to what the network's record says, or schedules the next look. */
  async settle(input: {
    id: string
    to: "sent" | "failed" | "expired" | "handedOff"
    reason?: string | null
    nextCheckAt?: Date
    sentAt?: Date | null
  }): Promise<boolean> {
    const result = await db.execute<{ id: string }>(sql`
      UPDATE "AdsLeadSignal"
      SET "state" = ${input.to}, "reason" = ${input.reason ?? null},
          "nextAttemptAt" = COALESCE(${input.nextCheckAt ?? null}::timestamptz, "nextAttemptAt"),
          "sentAt" = COALESCE(${input.sentAt ?? null}::timestamptz, "sentAt"), "updatedAt" = now()
      WHERE "id" = ${input.id}::bigint AND "state" IN ('handedOff', 'failed')
      RETURNING "id"::text AS "id"
    `)
    return result.rows.length > 0
  },

  /** A failed signal past the time a network accepts it is expired, so it is not retried into a refusal. */
  async expireFailed(input: {
    id: string
    workspaceId: string
  }): Promise<void> {
    await db.execute(sql`
      UPDATE "AdsLeadSignal"
      SET "state" = 'expired', "reason" = 'tooOld', "updatedAt" = now()
      WHERE "id" = ${input.id}::bigint AND "workspaceId" = ${input.workspaceId}::bigint AND "state" = 'failed'
    `)
  },

  /** A failed signal that never reached the network's sender is tried again from the start. */
  async resetFailed(input: {
    id: string
    workspaceId: string
    now: Date
  }): Promise<boolean> {
    const result = await db.execute<{ id: string }>(sql`
      UPDATE "AdsLeadSignal"
      SET "state" = 'claimed', "reason" = NULL, "attempts" = 0, "nextAttemptAt" = ${input.now},
          "updatedAt" = now()
      WHERE "id" = ${input.id}::bigint AND "workspaceId" = ${input.workspaceId}::bigint
        AND "state" = 'failed' AND "deliveryRef" IS NULL
      RETURNING "id"::text AS "id"
    `)
    return result.rows.length > 0
  },

  /** A failed signal the network's sender holds a failed record of goes back to waiting on it. */
  async markRedriven(input: {
    id: string
    workspaceId: string
    nextCheckAt: Date
  }): Promise<boolean> {
    const result = await db.execute<{ id: string }>(sql`
      UPDATE "AdsLeadSignal"
      SET "state" = 'handedOff', "reason" = NULL, "nextAttemptAt" = ${input.nextCheckAt}, "updatedAt" = now()
      WHERE "id" = ${input.id}::bigint AND "workspaceId" = ${input.workspaceId}::bigint
        AND "state" = 'failed' AND "deliveryRef" IS NOT NULL
      RETURNING "id"::text AS "id"
    `)
    return result.rows.length > 0
  },

  /**
   * The click of an erased lead leaves its signals and the network's copies of them, and the
   * signals still waiting are cancelled. A conversion that was not sent yet is failed so it is
   * never sent for an erased lead; one already being sent cannot be recalled. `leadIds` is a
   * subquery of lead ids; the stage rows stay, as the proof the stage was used.
   */
  async scrubForLeads(leadIds: SQL, tx: DatabaseClient): Promise<void> {
    await tx.execute(sql`
      UPDATE "GoogleAdsConversionEvent" AS event
      SET "clickId" = ${ERASED_CLICK_ID}, "updatedAt" = now(),
          "status" = CASE WHEN event."status" = 'pending' THEN 'failed'::"googleAdsEventStatus" ELSE event."status" END,
          "error" = CASE WHEN event."status" = 'pending' THEN ${ERASED_EVENT_ERROR} ELSE event."error" END,
          "failureStage" = CASE WHEN event."status" = 'pending' THEN 'delivery'::"googleAdsFailureStage" ELSE event."failureStage" END
      FROM "AdsLeadSignal" AS signal
      WHERE signal."deliveryRef" = event."id" AND signal."leadId" IN (${leadIds})
        AND event."source" = 'lead'
    `)
    await tx.execute(sql`
      UPDATE "AdsLeadSignal"
      SET "clickId" = NULL, "destination" = NULL,
          "state" = CASE WHEN "state" = 'pending' THEN 'cancelled' ELSE "state" END, "updatedAt" = now()
      WHERE "leadId" IN (${leadIds})
    `)
  },
}
