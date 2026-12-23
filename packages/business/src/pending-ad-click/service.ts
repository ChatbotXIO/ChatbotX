import { db, toLoggableDatabaseError } from "@chatbotx.io/database/client"
import {
  createMessageRepository,
  type DuePendingAdClick,
  type PendingAdClickCreateValues,
  type PendingAdClickCursor,
  pendingAdClickRepository,
} from "@chatbotx.io/database/repositories"
import { enqueueAdsAttributionRecountForTouches } from "../ads-attribution/recount-enqueue"
import { toAdTouches } from "../contact-referral-event/ad-touch"
import { contactReferralEventService } from "../contact-referral-event/service"
import { logger } from "../logger"

/** A row younger than this is left to the live path, which usually finishes in seconds. */
const REPAIR_DELAY_MS = 5 * 60 * 1000
/**
 * A row older than this is deleted, so the table stays bounded. By then the
 * repair job has had a day of runs to log its touch, so only a row whose
 * message was never stored (or whose touch write keeps failing) remains. It
 * also outlasts the retries of the incoming-message job, whose row it is: that
 * job has 2 attempts with a 5 s backoff (`defaultJobOptions`), each running up
 * to the worker's lock duration (10 minutes or more), plus one stalled
 * recovery.
 */
const PENDING_EXPIRY_MS = 24 * 60 * 60 * 1000
/**
 * How far before the row a stored message may be dated. The message is saved
 * right after the row is written and stamped at save time, so only a clock
 * difference between the worker and the database can put it earlier.
 */
const MESSAGE_LOOKBACK_MS = 5 * 60 * 1000

/** What logging the touch of a pending click needs. */
type PendingClick = Pick<
  DuePendingAdClick,
  | "channel"
  | "contactId"
  | "contactInboxId"
  | "referral"
  | "sourceId"
  | "workspaceId"
>

class PendingAdClickService {
  /**
   * Remembers an ad click before the message carrying it is saved, so a worker
   * that stops after the save cannot lose it (see `repair`). Best effort: a
   * failure is logged and never stops the message. A referral that holds no ad
   * (a ref link) leaves nothing to remember. Returns whether the referral holds
   * an ad, which is when the click has a touch to settle.
   */
  async record(input: PendingAdClickCreateValues): Promise<boolean> {
    const { referral, sourceId } = input
    if (
      toAdTouches(referral, { occurredAt: new Date(), eventKey: sourceId })
        .length === 0
    ) {
      return false
    }

    try {
      await pendingAdClickRepository.insertIgnoreDuplicate(input)
    } catch (error) {
      logger.error(
        {
          err: toLoggableDatabaseError(error),
          workspaceId: input.workspaceId,
          contactInboxId: input.contactInboxId,
        },
        "Could not remember an ad click before saving its message",
      )
    }
    return true
  }

  /** One keyset page of the rows in the repair window, oldest first. */
  async listDue(input: {
    after: PendingAdClickCursor | null
    limit: number
    now: Date
  }): Promise<DuePendingAdClick[]> {
    return await pendingAdClickRepository.listDue({
      after: input.after,
      createdAfter: new Date(input.now.getTime() - PENDING_EXPIRY_MS),
      createdBefore: new Date(input.now.getTime() - REPAIR_DELAY_MS),
      limit: input.limit,
    })
  }

  /** Deletes up to `limit` rows past their expiry; returns how many it deleted. */
  async expire(input: { limit: number; now: Date }): Promise<number> {
    return await pendingAdClickRepository.deleteExpired({
      createdBefore: new Date(input.now.getTime() - PENDING_EXPIRY_MS),
      limit: input.limit,
    })
  }

  /**
   * Logs the touch of each click of one workspace whose live write never
   * finished. One read finds the stored messages of all `rows` by contact inbox
   * and source id; each touch is recorded with its message's own key and time,
   * exactly as the live path does, so a click already logged is deduplicated,
   * never added twice. A touch and the removal of its row commit together. A
   * row whose message is not stored yet stays (`expire` removes it in the end),
   * and so does one whose touch write failed (logged; the next run retries it).
   * Returns how many touches were recorded.
   */
  async repair(
    workspaceId: string,
    rows: readonly DuePendingAdClick[],
  ): Promise<number> {
    if (rows.length === 0) {
      return 0
    }
    const lookbackStart = (row: DuePendingAdClick) =>
      new Date(row.createdAt.getTime() - MESSAGE_LOOKBACK_MS)
    const stored = await (await createMessageRepository()).findManyBySourceIds({
      workspaceId,
      contactInboxIds: rows.map((row) => row.contactInboxId),
      sourceIds: rows.map((row) => row.sourceId),
      sinceTime: new Date(
        Math.min(...rows.map((row) => lookbackStart(row).getTime())),
      ),
      // A replica may not hold a just-stored message yet.
      consistentRead: true,
    })

    let recorded = 0
    for (const row of rows) {
      // The read crosses inboxes with sources: only the row's own pair counts.
      const message = stored.find(
        (candidate) =>
          candidate.contactInboxId === row.contactInboxId &&
          candidate.sourceId === row.sourceId &&
          candidate.createdAt >= lookbackStart(row),
      )
      if (!message) {
        continue
      }
      try {
        await this.logTouch(row, message.createdAt)
        recorded += 1
      } catch (error) {
        logger.warn(
          {
            err: toLoggableDatabaseError(error),
            workspaceId,
            contactInboxId: row.contactInboxId,
          },
          "Could not repair a pending ad click",
        )
      }
    }
    return recorded
  }

  /**
   * For a message that was already stored when its job ran (a redelivery, or a
   * retry after a worker stopped): logs the touch now, with the stored
   * message's key and time, instead of waiting for the repair job. The touch
   * is deduplicated by its key, so one already logged adds nothing, and it
   * removes the row. Best effort like `record`: a failure is logged and the
   * repair job retries it.
   */
  async settleStoredMessage(input: {
    row: PendingClick
    messageCreatedAt: Date
  }): Promise<void> {
    try {
      await this.logTouch(input.row, input.messageCreatedAt)
    } catch (error) {
      logger.error(
        {
          err: toLoggableDatabaseError(error),
          workspaceId: input.row.workspaceId,
          contactInboxId: input.row.contactInboxId,
        },
        "Could not log the ad click of an already stored message",
      )
    }
  }

  private async logTouch(
    row: PendingClick,
    messageCreatedAt: Date,
  ): Promise<void> {
    const touches = await db.transaction(
      async (tx) =>
        await contactReferralEventService.recordAdTouches(
          {
            workspaceId: row.workspaceId,
            contactId: row.contactId,
            contactInboxId: row.contactInboxId,
            channel: row.channel,
            referral: row.referral,
            occurrence: {
              occurredAt: messageCreatedAt,
              eventKey: row.sourceId,
            },
          },
          tx,
        ),
    )
    // The touches are committed: messages they can now be credited to are re-derived.
    await enqueueAdsAttributionRecountForTouches({
      workspaceId: row.workspaceId,
      contactId: row.contactId,
      contactInboxId: row.contactInboxId,
      touches,
    })
  }
}

export const pendingAdClickService = new PendingAdClickService()
