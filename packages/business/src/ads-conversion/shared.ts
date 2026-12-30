import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  adsConversionEventRepository,
  latestAdTouchKey,
  metaCapiDestinationRepository,
} from "@chatbotx.io/database/repositories"
import type { AdsConversionEventModel } from "@chatbotx.io/database/types"
import { DEFAULT_ADS_CONVERSION_CHANNEL } from "@chatbotx.io/utils/channel"
import {
  enqueueIntegrationJob,
  IntegrationJobAction,
} from "@chatbotx.io/worker-config"
import { contactReferralEventService } from "../contact-referral-event/service"
import { adsConversionConversionSource } from "../conversions/history-row"
import {
  type AlreadySent,
  alreadySentOf,
  orderOccurrenceFor,
} from "../conversions/order-occurrence"
import { logger } from "../logger"
import {
  ADS_INTEGRATION_FK_BY_CHANNEL,
  type AdsEligibleChannel,
  isAdsEligibleChannel,
} from "./channel-fields"

/** The channel and integration an event row reports to; a row with none is a bug. */
function destinationOfRow(row: AdsInsertValues): {
  channel: AdsEligibleChannel
  integrationId: string
} {
  const channel = row.channel ?? DEFAULT_ADS_CONVERSION_CHANNEL
  const integrationId = isAdsEligibleChannel(channel)
    ? row[ADS_INTEGRATION_FK_BY_CHANNEL[channel]]
    : null
  if (!(isAdsEligibleChannel(channel) && integrationId)) {
    throw new Error(`Ads conversion insert has no integration (${channel})`)
  }
  return { channel, integrationId }
}

/** The one job id of an event's send job; contains no `:` (BullMQ rejects it). */
export const adsConversionSendJobId = (eventId: string): string =>
  `ads-conversion-send-${eventId}`

/**
 * Enqueues the CAPI send job for a `pending` `AdsConversionEvent` row, keyed
 * by the deterministic job id so a re-enqueue (the pending redrive, a repeated
 * `enqueuePendingConversionEvents`) is idempotent at the queue layer.
 */
export async function enqueueSendConversionEvent(
  event: Pick<AdsConversionEventModel, "id" | "workspaceId">,
): Promise<void> {
  await enqueueIntegrationJob(
    {
      type: IntegrationJobAction.sendConversionEvent,
      data: {
        adsConversionEventId: event.id,
        workspaceId: event.workspaceId,
      },
    },
    {
      jobId: adsConversionSendJobId(event.id),
    },
  )
}

/**
 * Enqueues the send job of rows that were just committed. Best effort: a row
 * whose enqueue fails stays `pending` and the pending redrive delivers it.
 */
export async function enqueuePendingConversionEvents(
  events: Pick<AdsConversionEventModel, "id" | "workspaceId">[],
): Promise<void> {
  await Promise.all(
    events.map(async (event) => {
      try {
        await enqueueSendConversionEvent(event)
      } catch (err) {
        logger.warn(
          { err, eventId: event.id, workspaceId: event.workspaceId },
          "ads conversion: could not enqueue a committed event; the pending redrive will",
        )
      }
    }),
  )
}

/** A row with no click id and no ad id came from no ad: it must not be credited to an older touch. */
const namesAd = (row: Pick<AdsInsertValues, "ctwaClid" | "adId">): boolean =>
  Boolean(row.ctwaClid || row.adId)

/**
 * The one place a Meta conversion row is linked to the ad touch it was
 * credited to, so every insert path (rules, templateSent, automatic events)
 * resolves it the same way.
 */
export async function withMetaAttributedTouch<
  T extends Parameters<
    typeof adsConversionEventRepository.insertIgnoreDuplicate
  >[0],
>(
  values: T,
  tx?: DatabaseClient,
): Promise<T & { referralEventId: string | null }> {
  const referralEventId = namesAd(values)
    ? await contactReferralEventService.findAttributedTouchId(
        {
          workspaceId: values.workspaceId,
          contactInboxId: values.contactInboxId,
          provider: "meta",
          clickId: values.ctwaClid,
          adId: values.adId,
        },
        tx,
      )
    : null
  return { ...values, referralEventId }
}

export type AdsInsertValues = Parameters<
  typeof adsConversionEventRepository.insertIgnoreDuplicate
>[0]

/** `inserted` is null when the unique `sourceEventId` already existed or the order's occurrence was already sent (`alreadySent`). */
export type AdsInsertResult = {
  inserted: AdsConversionEventModel | null
  alreadySent?: AlreadySent
}

/**
 * Stores a rule-created event unless its destination was disconnected by the
 * user (null). The insert holds the destination's shared advisory lock inside its
 * transaction, so the disconnect UPDATE waits for an insert in flight and no
 * insert survives it; lock order is destination lock first, then event rows.
 * `inserted` is null when the unique `sourceEventId` already existed.
 */
async function insertUnlessDisconnected(
  values: AdsInsertValues,
  tx?: DatabaseClient,
): Promise<AdsInsertResult | null> {
  const { channel, integrationId } = destinationOfRow(values)

  const run = async (client: DatabaseClient) => {
    const lock = await metaCapiDestinationRepository.lockForCreate(
      { channel, workspaceId: values.workspaceId, integrationId },
      client,
    )
    if (!lock || lock.isDisconnected) {
      logger.info(
        { workspaceId: values.workspaceId, channel, integrationId },
        "ads conversion event refused: destination disconnected",
      )
      return null
    }
    // An event of an order takes the `oncePerOrder` ledger in the same transaction.
    const occurrence = orderOccurrenceFor({
      dedup: lock.orderEventDedup,
      metaResourceId: lock.metaResourceId,
      source: adsConversionConversionSource[values.source ?? "rule"],
    })
    // An event that takes no ledger (perSource, or no order) is the plain insert it always was.
    if (!(values.storeOrderId && occurrence)) {
      return {
        inserted: await adsConversionEventRepository.insertIgnoreDuplicate(
          values,
          client,
        ),
      }
    }
    const stored =
      await adsConversionEventRepository.insertIgnoreDuplicateOrAlreadySent(
        values,
        client,
        occurrence,
      )
    return {
      inserted: stored.inserted,
      ...(stored.alreadySent
        ? { alreadySent: alreadySentOf(stored.alreadySent) }
        : {}),
    }
  }

  return tx ? await run(tx) : await db.transaction(run)
}

/**
 * Stores a pending rule-created event with its attributed ad touch, unless its
 * destination was disconnected (null). No enqueue: the caller enqueues once the
 * row is committed, or leaves it to the pending redrive. `inserted` is null
 * when the unique `sourceEventId` already existed.
 */
export async function insertPendingConversionEvent(
  values: AdsInsertValues,
  tx?: DatabaseClient,
): Promise<AdsInsertResult | null> {
  return await insertUnlessDisconnected(
    await withMetaAttributedTouch(values, tx),
    tx,
  )
}

/**
 * `insertPendingConversionEvent` for many events (no order among them) in a
 * constant number of queries: ONE attributed-touch lookup for all of them, and
 * per destination ONE advisory lock and ONE multi-row insert (with its summary
 * rows). The destination locks are taken in a fixed order (by channel and
 * integration id) so two batches never wait on each other crosswise. Rows of a
 * destination disconnected by the user are refused (the same as the single
 * insert); the rows that were new are returned.
 */
export async function insertPendingConversionEvents(
  values: Omit<AdsInsertValues, "storeOrderId">[],
  tx: DatabaseClient,
): Promise<AdsConversionEventModel[]> {
  const [first] = values
  if (!first) {
    return []
  }
  const pinOf = (row: AdsInsertValues) => ({
    contactInboxId: row.contactInboxId ?? "",
    clickId: row.ctwaClid,
    adId: row.adId,
  })
  const touchIds = await contactReferralEventService.findAttributedTouchIds(
    {
      workspaceId: first.workspaceId,
      provider: "meta",
      pins: values
        .filter((row) => row.contactInboxId && namesAd(row))
        .map(pinOf),
    },
    tx,
  )
  const withTouch = values.map((row) => ({
    ...row,
    referralEventId: touchIds.get(latestAdTouchKey(pinOf(row))) ?? null,
  }))

  const byDestination = Map.groupBy(withTouch, (row) => {
    const { channel, integrationId } = destinationOfRow(row)
    return `${channel}:${integrationId}`
  })

  const stored: AdsConversionEventModel[] = []
  for (const destination of [...byDestination.keys()].sort()) {
    const rows = byDestination.get(destination) ?? []
    const [head] = rows
    if (!head) {
      continue
    }
    const { channel, integrationId } = destinationOfRow(head)
    const lock = await metaCapiDestinationRepository.lockForCreate(
      { channel, workspaceId: head.workspaceId, integrationId },
      tx,
    )
    if (!lock || lock.isDisconnected) {
      logger.info(
        { workspaceId: head.workspaceId, channel, integrationId },
        "ads conversion events refused: destination disconnected",
      )
      continue
    }
    stored.push(
      ...(await adsConversionEventRepository.insertManyIgnoreDuplicate(
        rows,
        tx,
      )),
    )
  }
  return stored
}
