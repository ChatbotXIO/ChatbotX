import { and, type DatabaseClient, eq, inArray, sql } from "../../client"
import type { AdsOutcomeType } from "../../partials"
import { advertisingAttributionFactModel } from "../../schema"
import type { AdvertisingAttributionFactModel } from "../../types"

/** The attribution version the conversation and phone facts are written with. */
export const LAST_TOUCH_7D_VERSION = "last_touch_7d_v1"

/** Everything a fact stores except the revision and compute time, which the upsert owns. */
export type AttributionFactPayload = Pick<
  AdvertisingAttributionFactModel,
  | "workspaceId"
  | "outcomeType"
  | "outcomeKey"
  | "outcomeOccurredAt"
  | "contactId"
  | "contactInboxId"
  | "inboxId"
  | "channel"
  | "state"
  | "network"
  | "adKey"
  | "campaignId"
  | "referralEventId"
  | "touchAt"
>

const sameInstant = (a: Date | null, b: Date | null): boolean =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null)

/** Whether a stored fact already says what `payload` says (revision and compute time aside). */
export const isSameFactPayload = (
  stored: AdvertisingAttributionFactModel,
  payload: AttributionFactPayload,
): boolean =>
  stored.state === payload.state &&
  stored.contactId === payload.contactId &&
  stored.contactInboxId === payload.contactInboxId &&
  stored.inboxId === payload.inboxId &&
  stored.channel === payload.channel &&
  stored.network === payload.network &&
  stored.adKey === payload.adKey &&
  stored.campaignId === payload.campaignId &&
  stored.referralEventId === payload.referralEventId &&
  sameInstant(stored.touchAt, payload.touchAt) &&
  sameInstant(stored.outcomeOccurredAt, payload.outcomeOccurredAt)

/**
 * Raw SQL for the FK-less, `workspaceId`-hash-partitioned
 * `AdvertisingAttributionFact` table. Every statement carries `workspaceId`
 * first so it prunes to one partition.
 */
export const advertisingAttributionFactRepository = {
  async deleteByContactIds(
    input: { contactIds: string[]; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<number> {
    const contactIds = Array.from(new Set(input.contactIds))
    if (contactIds.length === 0) {
      return 0
    }

    const result = await tx.execute<Record<string, unknown>>(sql`
      DELETE FROM "AdvertisingAttributionFact"
      WHERE "workspaceId" = ${input.workspaceId}::bigint
        AND "contactId" = ANY(ARRAY[${sql.join(
          contactIds.map((id) => sql`${id}`),
          sql`, `,
        )}]::bigint[])
    `)

    return result.rowCount ?? 0
  },

  /** The stored facts of one outcome type, by outcome key. */
  async findMany(
    input: {
      workspaceId: string
      outcomeType: AdsOutcomeType
      outcomeKeys: string[]
    },
    tx: DatabaseClient,
  ): Promise<AdvertisingAttributionFactModel[]> {
    if (input.outcomeKeys.length === 0) {
      return []
    }
    return await tx
      .select()
      .from(advertisingAttributionFactModel)
      .where(
        and(
          eq(advertisingAttributionFactModel.workspaceId, input.workspaceId),
          eq(advertisingAttributionFactModel.outcomeType, input.outcomeType),
          inArray(
            advertisingAttributionFactModel.outcomeKey,
            input.outcomeKeys,
          ),
          eq(
            advertisingAttributionFactModel.attributionVersion,
            LAST_TOUCH_7D_VERSION,
          ),
        ),
      )
  },

  /**
   * Writes a fact. `stored` is the row the caller read under the
   * per-contact-inbox lock (null when there is none), so the read and the write
   * cannot interleave with another writer. The revision is the stored one plus
   * one, but only when the payload changed; an unchanged payload writes
   * nothing, and a write whose revision is not higher than the stored one never
   * lands. Resolves whether a row was written.
   */
  async upsert(
    payload: AttributionFactPayload,
    stored: AdvertisingAttributionFactModel | null,
    tx: DatabaseClient,
    now: Date = new Date(),
  ): Promise<boolean> {
    if (stored && isSameFactPayload(stored, payload)) {
      return false
    }
    const revision = String(BigInt(stored?.revision ?? "0") + 1n)
    const result = await tx
      .insert(advertisingAttributionFactModel)
      .values({
        ...payload,
        attributionVersion: LAST_TOUCH_7D_VERSION,
        revision,
        computedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          advertisingAttributionFactModel.workspaceId,
          advertisingAttributionFactModel.outcomeType,
          advertisingAttributionFactModel.outcomeKey,
          advertisingAttributionFactModel.attributionVersion,
        ],
        set: {
          outcomeOccurredAt: payload.outcomeOccurredAt,
          contactId: payload.contactId,
          contactInboxId: payload.contactInboxId,
          inboxId: payload.inboxId,
          channel: payload.channel,
          state: payload.state,
          network: payload.network,
          adKey: payload.adKey,
          campaignId: payload.campaignId,
          referralEventId: payload.referralEventId,
          touchAt: payload.touchAt,
          revision,
          computedAt: now,
        },
        setWhere: sql`${advertisingAttributionFactModel.revision} < ${revision}::bigint`,
      })
    return (result.rowCount ?? 0) > 0
  },
}
