import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  adsConversionEventRepository,
  type ConversionEventValues,
  type ConversionHistoryLinks,
  conversionEventRepository,
  conversionStatRepository,
  metaCapiDestinationRepository,
  metaCapiEventRepository,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import type {
  AdsConversionEventModel,
  MetaCapiEventModel,
} from "@chatbotx.io/database/types"
import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import {
  type UpdateAdsCapiStatusInput,
  updateAdsCapiStatusInput,
} from "../ads-conversion/schema"
import { logger } from "../logger"
import {
  type FinishSendingInput,
  finishSendingInput,
} from "../meta-conversions/schema"
import {
  adsConversionDestination,
  lastSentOfHistoryRow,
  toAdsConversionHistoryRow,
  toMetaCapiHistoryRow,
} from "./history-row"
import { localDateOf } from "./local-days"

/**
 * The history half of a terminal transition: the `ConversionEvent` row and the
 * "this workspace-day changed" marker for the stat rollup. Runs in the caller's
 * transaction, right after the fenced working-table update succeeded. The day's
 * shared lock is taken first and held to commit, so the rollup (which locks the
 * day exclusively) cannot recompute it while this write is uncommitted. The
 * `timezone` it was given was read under the workspace's shared time zone lock in
 * the same transaction (`endInTransaction`).
 */
async function recordTerminalHistory(
  input: { row: ConversionEventValues; timezone: string },
  tx: DatabaseClient,
): Promise<void> {
  const day = {
    workspaceId: input.row.workspaceId,
    localDate: localDateOf(input.row.occurredAt, input.timezone),
  }
  await conversionStatRepository.lockDayShared(day, tx)
  await conversionEventRepository.recordTerminal(input.row, tx)
  await conversionStatRepository.markDirty([day], tx)
}

/**
 * Moves the destination's "last sent" forward after a production `sent` event
 * committed. Runs after the transaction, not in it: the integration row is read
 * by the create paths and written by the setup actions, so taking it inside the
 * delivery transaction would add a lock between the working rows and the history
 * that no other path orders against. A failure here only delays the "last sent"
 * of the destination, so it never fails a delivery: the stats rollup of the
 * event's day repairs it (it advances the column from the day's sent events)
 * within one rollup interval.
 */
async function recordLastSent(row: ConversionEventValues): Promise<void> {
  const lastSent = lastSentOfHistoryRow(row)
  if (!lastSent) {
    return
  }
  try {
    await metaCapiDestinationRepository.touchLastSent(lastSent)
  } catch (err) {
    logger.warn(
      { err, workspaceId: row.workspaceId, destinationKey: row.destinationKey },
      "conversion destination last-sent update failed",
    )
  }
}

type TerminalStore<
  TEvent extends Pick<MetaCapiEventModel, "workspaceId" | "contactInboxId">,
> = {
  /** The store's fenced write of the terminal status; null when it did not apply (a lost lease, a lost compare-and-set). */
  finish: (tx: DatabaseClient) => Promise<TEvent | null>
  destinationOf: (event: TEvent) => {
    channel: MetaCapiChannel
    integrationId: string
  }
  toHistoryRow: (
    event: TEvent,
    links: ConversionHistoryLinks,
  ) => ConversionEventValues
}

/**
 * The transaction every terminal status goes through: the store's fenced write,
 * then the history row and the stat marker. A write that does not apply
 * (another worker ended the event, or its lease was lost) records nothing.
 */
async function endInTransaction<
  TEvent extends Pick<MetaCapiEventModel, "workspaceId" | "contactInboxId">,
>(workspaceId: string, store: TerminalStore<TEvent>): Promise<TEvent | null> {
  const ended = await db.transaction(async (tx) => {
    // The time zone is resolved under the shared time zone lock, inside this
    // transaction: a zone change waits for this write and marks its days before
    // any later write reads the new zone, so this write's day is never marked by
    // a zone that was already replaced.
    await conversionStatRepository.lockTimezoneShared([workspaceId], tx)
    const [workspace] = await workspaceRepository.listTimezones(
      [workspaceId],
      tx,
    )
    if (!workspace) {
      throw new Error(`Workspace ${workspaceId} not found`)
    }
    const event = await store.finish(tx)
    if (!event) {
      return null
    }

    const { channel, integrationId } = store.destinationOf(event)
    const links = await conversionEventRepository.resolveLinks(
      {
        workspaceId: event.workspaceId,
        channel,
        integrationId,
        contactInboxId: event.contactInboxId,
      },
      tx,
    )
    const row = store.toHistoryRow(event, links)
    await recordTerminalHistory({ row, timezone: workspace.timezone }, tx)

    return { event, row }
  })
  if (!ended) {
    return null
  }
  await recordLastSent(ended.row)
  return ended.event
}

/**
 * The one way a `MetaCapiEvent` reaches a terminal status (sent, failed,
 * skipped_*): the send-lease-fenced update, then the history row and the stat
 * marker. A transient retry release is not terminal and does not come here.
 * Nothing else may call `metaCapiEventRepository.finishSending`.
 */
export async function metaCapiTerminalTransition(
  input: FinishSendingInput,
): Promise<MetaCapiEventModel | null> {
  const parsed = finishSendingInput.parse(input)
  const { carriedTestCode, ...finishInput } = parsed

  return await endInTransaction(parsed.workspaceId, {
    finish: (tx) => metaCapiEventRepository.finishSending(finishInput, tx),
    destinationOf: (event) => event,
    toHistoryRow: (event, links) =>
      toMetaCapiHistoryRow(event, links, new Date(), { carriedTestCode }),
  })
}

/**
 * The one way an `AdsConversionEvent` reaches a terminal status (sent, failed,
 * skipped_*): the `pending -> terminal` compare-and-set, then the history row
 * and the stat marker. Nothing else may call
 * `adsConversionEventRepository.updateCapiStatus`.
 */
export async function adsConversionTerminalTransition(
  input: UpdateAdsCapiStatusInput,
): Promise<AdsConversionEventModel | null> {
  const parsed = updateAdsCapiStatusInput.parse(input)

  return await endInTransaction(parsed.workspaceId, {
    finish: (tx) => adsConversionEventRepository.updateCapiStatus(parsed, tx),
    destinationOf: adsConversionDestination,
    toHistoryRow: (event, links) =>
      toAdsConversionHistoryRow(event, links, new Date()),
  })
}
