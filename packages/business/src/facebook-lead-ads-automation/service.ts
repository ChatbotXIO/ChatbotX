import {
  and,
  db,
  eq,
  inArray,
  isUniqueViolationError,
  relationsFilterToSQL,
  sql,
  type Transaction,
} from "@chatbotx.io/database/client"
import {
  type AdsLeadRolloutMode,
  type AdsLeadRoute,
  ALL_FORMS_ID,
  type FacebookLeadFieldMappings,
  LEGACY_LEAD_NETWORK,
} from "@chatbotx.io/database/partials"
import {
  adsLeadIdentityRepository,
  adsLeadRolloutRepository,
  isLeadIdentityErased,
  type LeadIdentity,
  lockLeadIdentity,
} from "@chatbotx.io/database/repositories/ads-lead"
import {
  facebookLeadAdsAutomationModel,
  facebookLeadAdsLeadModel,
} from "@chatbotx.io/database/schema"
import {
  getPaginationWithDefaults,
  likeContains,
  parseOrderByAsObject,
} from "@chatbotx.io/database/utils"
import { createId } from "@chatbotx.io/utils"
import { adsLeadException } from "../ads-lead/errors"
import { ADS_LEAD_PROTOCOL } from "../ads-lead/protocol"
import { BaseService } from "../base.service"
import { validationException } from "../errors"

type ListInput = {
  workspaceId: string
  page?: number
  perPage: number
  keyword?: string | null
  sort?: { id: string; desc: boolean }[]
}

type CreateInput = {
  workspaceId: string
  name: string
  pageId: string
  pageName?: string | null
  formId: string
  formName?: string | null
  fieldMapping: FacebookLeadFieldMappings
  duplicateMessage: string
}

type UpdateInput = Partial<Pick<CreateInput, "name" | "fieldMapping">>

class FacebookLeadAdsAutomationService extends BaseService {
  async list(input: ListInput) {
    const where = {
      workspaceId: input.workspaceId,
      ...(input.keyword
        ? { name: { ilike: likeContains(input.keyword) } }
        : {}),
    }
    const pagination = getPaginationWithDefaults(input)
    const orderBy = parseOrderByAsObject(facebookLeadAdsAutomationModel, input)

    const [data, totalRows] = await Promise.all([
      db.query.facebookLeadAdsAutomationModel.findMany({
        where,
        orderBy,
        ...pagination,
      }),
      db.$count(
        facebookLeadAdsAutomationModel,
        relationsFilterToSQL(facebookLeadAdsAutomationModel, where),
      ),
    ])

    const pageCount = Math.ceil(totalRows / input.perPage)
    return { data, pageCount }
  }

  findById(props: { workspaceId: string; id: string }) {
    return db.query.facebookLeadAdsAutomationModel.findFirst({
      where: { id: props.id, workspaceId: props.workspaceId },
    })
  }

  /**
   * Resolve the automation that should handle a lead for (workspace, page,
   * form). A form-specific automation wins over an "all forms" (`*`) one so the
   * more specific field mapping applies.
   */
  async findMatching(props: {
    workspaceId: string
    pageId: string
    formId: string
  }) {
    const rows = await db.query.facebookLeadAdsAutomationModel.findMany({
      where: {
        workspaceId: props.workspaceId,
        pageId: props.pageId,
        formId: { in: [props.formId, ALL_FORMS_ID] },
      },
    })
    return (
      rows.find((row) => row.formId === props.formId) ??
      rows.find((row) => row.formId === ALL_FORMS_ID)
    )
  }

  async create(input: CreateInput) {
    try {
      const [row] = await db
        .insert(facebookLeadAdsAutomationModel)
        .values({
          id: createId(),
          workspaceId: input.workspaceId,
          name: input.name,
          pageId: input.pageId,
          pageName: input.pageName ?? null,
          formId: input.formId,
          formName: input.formName ?? null,
          fieldMapping: input.fieldMapping,
        })
        .returning()
      return row
    } catch (error) {
      if (isUniqueViolationError(error)) {
        throw validationException("formId", input.duplicateMessage)
      }
      throw error
    }
  }

  async update(props: { workspaceId: string; id: string }, input: UpdateInput) {
    const [row] = await db
      .update(facebookLeadAdsAutomationModel)
      .set(input)
      .where(
        and(
          eq(facebookLeadAdsAutomationModel.id, props.id),
          eq(facebookLeadAdsAutomationModel.workspaceId, props.workspaceId),
        ),
      )
      .returning()
    return row
  }

  /**
   * Deleting an automation cascades its legacy leads away. Their identities are copied first,
   * in the same transaction, so the link between a person and a lead survives for the
   * contact-deletion hook. The workspace comes from the automation rows (a legacy lead may
   * still have no workspace of its own), and only automations of this workspace are touched.
   */
  async deleteMany(props: { workspaceId: string; ids: string[] }) {
    await db.transaction(async (tx) => {
      const automations = await tx
        .select({ id: facebookLeadAdsAutomationModel.id })
        .from(facebookLeadAdsAutomationModel)
        .where(
          and(
            eq(facebookLeadAdsAutomationModel.workspaceId, props.workspaceId),
            inArray(facebookLeadAdsAutomationModel.id, props.ids),
          ),
        )
        .for("update")
      await adsLeadIdentityRepository.captureForAutomations(
        {
          workspaceId: props.workspaceId,
          automationIds: automations.map((automation) => automation.id),
        },
        tx,
      )
      await tx
        .delete(facebookLeadAdsAutomationModel)
        .where(
          and(
            eq(facebookLeadAdsAutomationModel.workspaceId, props.workspaceId),
            inArray(facebookLeadAdsAutomationModel.id, props.ids),
          ),
        )
    })
  }

  async incrementLeadsHandled(id: string) {
    await db
      .update(facebookLeadAdsAutomationModel)
      .set({
        leadsHandledCount: sql`${facebookLeadAdsAutomationModel.leadsHandledCount} + 1`,
      })
      .where(eq(facebookLeadAdsAutomationModel.id, id))
  }
}

export const facebookLeadAdsAutomationService =
  new FacebookLeadAdsAutomationService()

export { AdsLeadErasedError } from "@chatbotx.io/database/repositories/ads-lead"

/** The protocol the first lead processor stamps on its rows (`engineProtocol`). */
const LEGACY_ATTEMPT_PROTOCOL = 1

/** How long a legacy attempt may go without a heartbeat before it counts as dead or wedged. */
const LEGACY_HEARTBEAT_STALE_MINUTES = 5

/** Longest wait after a supersede that keeps losing to a renewing heartbeat. */
const ARBITRATION_RETRY_SECONDS = 30
const ARBITRATION_MAX_REREADS = 3

type LeadReceiptInput = {
  workspaceId: string
  /** The network of the lead; Meta when omitted. */
  network?: string
  leadgenId: string
  formId: string
  adgroupId?: string | null
  route: AdsLeadRoute
  /** What a network that delivers the whole lead (not just its id) sends with it. */
  delivered?: {
    answers: unknown
    submittedAt: Date | null
    isTest: boolean
    /** The click of the ad the lead came from (Google `gcl_id`). */
    clickId?: string | null
    /** The address that accepted the delivery: it is locked while the receipt is stored, so a delete cannot slip between. */
    endpointId?: string
    formName?: string | null
    adId?: string | null
    adsetId?: string | null
    campaignId?: string | null
  }
  /** The receipt was found by recovery, not delivered by the webhook. */
  recovered?: boolean
}

/** What `claim` did: an attempt now owns the lead, the lead is already handled or erased, or it became a receipt. */
export type LeadClaimResult =
  | { kind: "claimed"; id: string }
  | { kind: "skipped" }
  | { kind: "receipt" }

/** What the receipt engine does with a lead that the first processor may also have handled. */
export type LegacyArbitration =
  | { decision: "process" }
  | { decision: "handled"; legacyRowId: string }
  | { decision: "wait"; until: Date }

type LegacyAttemptRow = {
  id: string
  engineProtocol: number | null
  done: boolean
  superseded: boolean
  stale: boolean
  waitUntil: Date | string
}

/** The rollout row under a shared lock: it conflicts with the controller's flip, so it cannot change before commit. */
const readRolloutForShare = async (
  tx: Transaction,
): Promise<{ mode: AdsLeadRolloutMode; quietUntil: Date | null }> => {
  const row = await adsLeadRolloutRepository.readForShare(tx)
  return {
    mode: row?.mode ?? "legacy",
    quietUntil: row?.quietUntil ? new Date(row.quietUntil) : null,
  }
}

/** The lead rows of one identity written by the first processor, with the facts the arbitration needs. */
const legacyAttemptRows = async (
  identity: LeadIdentity,
  tx: Transaction,
): Promise<LegacyAttemptRow[]> => {
  const result = await tx.execute<LegacyAttemptRow>(sql`
    SELECT lead."id", lead."engineProtocol",
      lead."legacyDoneAt" IS NOT NULL AS "done",
      lead."legacySupersededAt" IS NOT NULL AS "superseded",
      COALESCE(lead."legacyHeartbeatAt", lead."createdAt") < now() - make_interval(mins => ${LEGACY_HEARTBEAT_STALE_MINUTES}) AS "stale",
      COALESCE(lead."legacyHeartbeatAt", lead."createdAt") + make_interval(mins => ${LEGACY_HEARTBEAT_STALE_MINUTES}) AS "waitUntil"
    FROM "FacebookLeadAdsLead" AS lead
    LEFT JOIN "FacebookLeadAdsAutomation" AS automation ON automation."id" = lead."automationId"
    WHERE lead."state" = 'legacy'
      AND lead."network" = ${identity.network}
      AND lead."leadgenId" = ${identity.leadgenId}
      AND COALESCE(lead."workspaceId", automation."workspaceId") = ${identity.workspaceId}::bigint
  `)
  return result.rows
}

/**
 * Inserts the receipt (or quarantined) row of a lead under the identity lock; a duplicate or an
 * erased lead stores nothing. A receipt accepted inside the quiet period after a flip waits for
 * its end. In receipts mode a delivery that the current binding vouches for (`received`) also
 * recovers a quarantined row of the same identity in place: it becomes the normal receipt.
 * Returns the id of the row now holding a receipt that waits to be processed (new, recovered, or
 * the one a redelivery found), so the caller can bring it forward; null for an erased lead, a
 * quarantined row and any other existing row.
 */
const insertReceipt = async (
  input: LeadReceiptInput & { state: "received" | "quarantined" },
  rollout: { mode: AdsLeadRolloutMode; quietUntil: Date | null },
  tx: Transaction,
): Promise<string | null> => {
  const identity = {
    workspaceId: input.workspaceId,
    network: input.network ?? LEGACY_LEAD_NETWORK,
    leadgenId: input.leadgenId,
  }
  if (input.delivered?.endpointId) {
    // Held until the transaction ends: the address cannot be deleted under the insert.
    const endpoint = await tx.execute<Record<string, unknown>>(
      sql`SELECT 1 FROM "AdsLeadWebhookEndpoint" WHERE "id" = ${input.delivered.endpointId}::bigint FOR SHARE`,
    )
    if (endpoint.rows.length === 0) {
      throw adsLeadException("endpointNotFound")
    }
  }
  await lockLeadIdentity(identity, tx)
  if (await isLeadIdentityErased(identity, tx)) {
    return null
  }
  const nextAttemptAt = sql`GREATEST(now(), COALESCE(${rollout.quietUntil}::timestamptz, now()))`
  if (input.state === "received" && rollout.mode === "receipts") {
    const recovered = await tx.execute<Record<string, unknown>>(sql`
      UPDATE "FacebookLeadAdsLead"
      SET "state" = 'received', "route" = ${JSON.stringify(input.route)}::jsonb, "recovered" = true,
          "formId" = ${input.formId}, "adgroupId" = COALESCE(${input.adgroupId ?? null}, "adgroupId"),
          "nextAttemptAt" = ${nextAttemptAt}, "updatedAt" = now()
      WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${identity.network}
        AND "leadgenId" = ${input.leadgenId} AND "state" = 'quarantined' AND "erasedAt" IS NULL
      RETURNING "id"
    `)
    const recoveredId = recovered.rows[0]?.id
    if (recoveredId !== undefined) {
      return String(recoveredId)
    }
  }
  const [inserted] = await tx
    .insert(facebookLeadAdsLeadModel)
    .values({
      id: createId(),
      workspaceId: input.workspaceId,
      network: identity.network,
      leadgenId: input.leadgenId,
      formId: input.formId || null,
      adgroupId: input.adgroupId ?? null,
      ...(input.delivered
        ? {
            answers: input.delivered.answers,
            submittedAt: input.delivered.submittedAt,
            isTest: input.delivered.isTest,
            clickId: input.delivered.clickId ?? null,
            formName: input.delivered.formName ?? null,
            adId: input.delivered.adId ?? null,
            adsetId: input.delivered.adsetId ?? null,
            campaignId: input.delivered.campaignId ?? null,
          }
        : {}),
      state: input.state,
      engineProtocol: ADS_LEAD_PROTOCOL,
      receivedAt: sql`now()`,
      recovered: input.recovered ?? false,
      nextAttemptAt: input.state === "received" ? nextAttemptAt : null,
      route: input.route,
    })
    .onConflictDoNothing()
    .returning({ id: facebookLeadAdsLeadModel.id })
  if (inserted) {
    return input.state === "received" ? inserted.id : null
  }
  const existing = await tx.execute<{ id: string }>(sql`
    SELECT "id"::text AS "id" FROM "FacebookLeadAdsLead"
    WHERE "workspaceId" = ${input.workspaceId}::bigint AND "network" = ${identity.network}
      AND "leadgenId" = ${input.leadgenId} AND "state" = 'received'
  `)
  return existing.rows[0]?.id ?? null
}

class FacebookLeadAdsLeadService extends BaseService {
  /** The rollout mode without a lock: a fast path only, `claim` and `acceptReceipt` re-read it under the lock. */
  async readRolloutMode(): Promise<AdsLeadRolloutMode> {
    const result = await db.execute<{ mode: AdsLeadRolloutMode }>(
      sql`SELECT "mode" FROM "AdsLeadRollout" WHERE "id" = 1`,
    )
    return result.rows[0]?.mode ?? "legacy"
  }

  /**
   * Claim a (automation, leadgen) pair for processing, deciding in one transaction what the
   * lead is: the rollout row is read `FOR SHARE` (it conflicts with the controller's flip, so
   * no attempt can start after the flip), then the identity lock is taken, then the row is
   * inserted. In receipts mode the lead becomes a receipt instead; an erased lead, or one any
   * engine already has a row for, is skipped. The row is stamped with the protocol and a first
   * heartbeat. Facebook re-delivers leadgen webhooks, so a repeat claim is a no-op.
   */
  async claim(
    props: LeadReceiptInput & {
      automationId: string
      formName?: string | null
    },
  ): Promise<LeadClaimResult> {
    return await db.transaction(async (tx) => {
      const rollout = await readRolloutForShare(tx)
      const identity = {
        workspaceId: props.workspaceId,
        network: LEGACY_LEAD_NETWORK,
        leadgenId: props.leadgenId,
      }
      if (rollout.mode === "receipts") {
        await insertReceipt({ ...props, state: "received" }, rollout, tx)
        return { kind: "receipt" }
      }
      await lockLeadIdentity(identity, tx)
      if (await isLeadIdentityErased(identity, tx)) {
        return { kind: "skipped" }
      }
      // Any row of any engine: a lead another automation, or the receipt engine, already has.
      const existing = await tx.execute<Record<string, unknown>>(sql`
        SELECT 1 FROM "FacebookLeadAdsLead" AS lead
        LEFT JOIN "FacebookLeadAdsAutomation" AS automation ON automation."id" = lead."automationId"
        WHERE lead."network" = ${identity.network}
          AND lead."leadgenId" = ${identity.leadgenId}
          AND COALESCE(lead."workspaceId", automation."workspaceId") = ${identity.workspaceId}::bigint
        LIMIT 1
      `)
      if (existing.rows.length > 0) {
        return { kind: "skipped" }
      }
      const [row] = await tx
        .insert(facebookLeadAdsLeadModel)
        .values({
          id: createId(),
          automationId: props.automationId,
          workspaceId: props.workspaceId,
          leadgenId: props.leadgenId,
          formId: props.formId,
          formName: props.formName ?? null,
          adgroupId: props.adgroupId ?? null,
          engineProtocol: LEGACY_ATTEMPT_PROTOCOL,
          legacyHeartbeatAt: sql`now()`,
        })
        .onConflictDoNothing()
        .returning({ id: facebookLeadAdsLeadModel.id })
      return row ? { kind: "claimed", id: row.id } : { kind: "skipped" }
    })
  }

  /**
   * Store a lead as a receipt without processing it. With `onlyInReceiptsMode` it does nothing
   * (`stored: false`) while the rollout is in legacy mode; without it the row is stored in
   * either mode (a quarantined lead). `receiptId` is the receipt that waits to be processed,
   * if any. The rollout row is read first, then the identity lock.
   */
  async acceptReceipt(
    input: LeadReceiptInput & {
      state: "received" | "quarantined"
      onlyInReceiptsMode: boolean
    },
  ): Promise<{ stored: boolean; receiptId: string | null }> {
    return await db.transaction(async (tx) => {
      const rollout = await readRolloutForShare(tx)
      if (input.onlyInReceiptsMode && rollout.mode !== "receipts") {
        return { stored: false, receiptId: null }
      }
      return {
        stored: true,
        receiptId: await insertReceipt(input, rollout, tx),
      }
    })
  }

  /**
   * Drop a claim so a retry can reprocess the lead. Callers must release when
   * the work guarded by `claim` fails — the unique index would otherwise make
   * every retry a silent no-op and the lead would be lost for good.
   */
  async release(props: { id: string }) {
    await db
      .delete(facebookLeadAdsLeadModel)
      .where(eq(facebookLeadAdsLeadModel.id, props.id))
  }

  /**
   * An admin's decision to drop a lead that was quarantined (queued by older code, so nothing
   * proves who accepted it): the answers are cleared and the row ends as a permanent failure
   * that stays as the identity guard, so a redelivery is not stored again. Repeating it is a
   * no-op. Any other state is `notQuarantined`; a lead outside the workspace is `notFound`.
   */
  async discardQuarantinedLead(props: {
    workspaceId: string
    leadId: string
  }): Promise<{ leadId: string }> {
    return await db.transaction(async (tx) => {
      const found = await tx.execute<{
        state: string
        failureReason: string | null
      }>(sql`
        SELECT "state", "failureReason" FROM "FacebookLeadAdsLead"
        WHERE "id" = ${props.leadId}::bigint AND "workspaceId" = ${props.workspaceId}::bigint
        FOR UPDATE
      `)
      const row = found.rows[0]
      if (!row) {
        throw adsLeadException("notFound")
      }
      if (row.state === "failed" && row.failureReason === "discarded") {
        return { leadId: props.leadId }
      }
      if (row.state !== "quarantined") {
        throw adsLeadException("notQuarantined")
      }
      await tx.execute(sql`
        UPDATE "FacebookLeadAdsLead"
        SET "state" = 'failed', "failureClass" = 'permanent', "failureReason" = 'discarded',
            "answers" = NULL, "consent" = NULL, "nextAttemptAt" = NULL, "updatedAt" = now()
        WHERE "id" = ${props.leadId}::bigint
      `)
      return { leadId: props.leadId }
    })
  }

  /** Proof of life of a running attempt; a superseded or finished attempt writes nothing. */
  async touchHeartbeat(props: { id: string }) {
    await db
      .update(facebookLeadAdsLeadModel)
      .set({ legacyHeartbeatAt: sql`now()` })
      .where(
        and(
          eq(facebookLeadAdsLeadModel.id, props.id),
          sql`${facebookLeadAdsLeadModel.legacyDoneAt} IS NULL`,
          sql`${facebookLeadAdsLeadModel.legacySupersededAt} IS NULL`,
        ),
      )
  }

  /** Whether the attempt still owns its claim: the row exists and nobody superseded it. */
  async isAttemptCurrent(props: { id: string }): Promise<boolean> {
    const row = await db.query.facebookLeadAdsLeadModel.findFirst({
      where: { id: props.id },
      columns: { legacySupersededAt: true },
    })
    return row !== undefined && row.legacySupersededAt === null
  }

  /** The last statement of a finished attempt: the lead is handled. A superseded attempt records nothing. */
  async markAttemptDone(props: { id: string }) {
    await db
      .update(facebookLeadAdsLeadModel)
      .set({ legacyDoneAt: sql`now()` })
      .where(
        and(
          eq(facebookLeadAdsLeadModel.id, props.id),
          sql`${facebookLeadAdsLeadModel.legacySupersededAt} IS NULL`,
        ),
      )
  }

  /**
   * What the receipt engine does with a lead the first processor may also hold (run at
   * processing time, in a transaction that already holds the rollout row `FOR SHARE`). A
   * finished attempt, or a row from code that predates the markers, means handled; an attempt
   * with a fresh heartbeat is alive, so wait for it; a stale one is dead or wedged and is
   * superseded by a conditional update whose affected rows are checked: on zero the rows are
   * read again, because zero does not prove completion (the attempt may have finished or
   * renewed its heartbeat in between).
   */
  async arbitrateLegacyAttempt(
    identity: LeadIdentity,
    tx: Transaction,
    rereads = 0,
  ): Promise<LegacyArbitration> {
    await lockLeadIdentity(identity, tx)
    const rows = await legacyAttemptRows(identity, tx)
    const handledRow = rows.find(
      (row) => row.done || row.engineProtocol === null,
    )
    if (handledRow) {
      return { decision: "handled", legacyRowId: handledRow.id }
    }
    const live = rows.filter((row) => !(row.superseded || row.stale))
    if (live.length > 0) {
      const until = Math.max(
        ...live.map((row) => new Date(row.waitUntil).getTime()),
      )
      return { decision: "wait", until: new Date(until) }
    }
    const stale = rows.filter((row) => !row.superseded)
    for (const row of stale) {
      const superseded = await tx.execute<Record<string, unknown>>(sql`
        UPDATE "FacebookLeadAdsLead" SET "legacySupersededAt" = now()
        WHERE "id" = ${row.id}::bigint
          AND "legacyDoneAt" IS NULL AND "legacySupersededAt" IS NULL
          AND COALESCE("legacyHeartbeatAt", "createdAt") < now() - make_interval(mins => ${LEGACY_HEARTBEAT_STALE_MINUTES})
        RETURNING "id"
      `)
      if (superseded.rows.length === 0) {
        if (rereads >= ARBITRATION_MAX_REREADS) {
          return {
            decision: "wait",
            until: new Date(Date.now() + ARBITRATION_RETRY_SECONDS * 1000),
          }
        }
        return await this.arbitrateLegacyAttempt(identity, tx, rereads + 1)
      }
    }
    return { decision: "process" }
  }

  /** Records a new contact's identity inside the transaction that creates it; throws `AdsLeadErasedError` when erased. */
  async linkNewContact(
    input: LeadIdentity & { contactId: string },
    tx: Transaction,
  ) {
    await adsLeadIdentityRepository.linkContact(input, tx)
  }

  /**
   * Links the lead to a contact that already exists, in one transaction with the contact row
   * locked (see `linkExistingContact`). False when the contact is gone.
   */
  async linkExistingContact(
    input: LeadIdentity & {
      contactId: string
      leadId: string
      processingToken?: string
    },
  ): Promise<boolean> {
    return await db.transaction((tx) =>
      adsLeadIdentityRepository.linkExistingContact(input, tx),
    )
  }

  async setFormName(props: { id: string; formName: string }) {
    await db
      .update(facebookLeadAdsLeadModel)
      .set({ formName: props.formName })
      .where(eq(facebookLeadAdsLeadModel.id, props.id))
  }

  /**
   * Store the ad, ad set and campaign of a claimed lead (`{{last_ad_name}}`,
   * `{{last_campaign_name}}`, …). Only provided values are written, so a lead
   * whose Graph read lacks a name keeps what it already had.
   */
  async setAdAttribution(props: {
    id: string
    adId?: string | null
    adName?: string | null
    adsetId?: string | null
    adsetName?: string | null
    campaignId?: string | null
    campaignName?: string | null
  }) {
    const { id, ...attribution } = props
    const values = Object.fromEntries(
      Object.entries(attribution).filter(([, value]) => Boolean(value)),
    ) as Partial<typeof attribution>
    if (Object.keys(values).length === 0) {
      return
    }
    await db
      .update(facebookLeadAdsLeadModel)
      .set(values)
      .where(eq(facebookLeadAdsLeadModel.id, id))
  }

  /**
   * The contact's newest Meta lead of the workspace. Backs the `{{last_lead_id}}`-style
   * variables: one indexed `LIMIT 1` read (FacebookLeadAdsLead_contactId_createdAt_idx).
   * The workspace is the lead's own, or its automation's while the backfill has not filled
   * it; a lead whose automation is gone (a receipt-engine lead) still counts. Leads of
   * other networks are not Meta Lead Ads and keep out of these variables.
   */
  async findLatestByContact(props: { workspaceId: string; contactId: string }) {
    return await db.query.facebookLeadAdsLeadModel.findFirst({
      where: {
        contactId: props.contactId,
        network: LEGACY_LEAD_NETWORK,
        OR: [
          { workspaceId: props.workspaceId },
          {
            workspaceId: { isNull: true },
            automation: { workspaceId: props.workspaceId },
          },
        ],
      },
      orderBy: { createdAt: "desc" },
      columns: {
        leadgenId: true,
        formId: true,
        formName: true,
        adgroupId: true,
        adId: true,
        adName: true,
        adsetId: true,
        adsetName: true,
        campaignId: true,
        campaignName: true,
        createdAt: true,
      },
    })
  }
}

export const facebookLeadAdsLeadService = new FacebookLeadAdsLeadService()
