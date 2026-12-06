import { db } from "@chatbotx.io/database/client"
import type { OrderEventDedup } from "@chatbotx.io/database/partials"
import {
  conversionOrderOccurrenceRepository,
  importRepository,
  type MetaCapiEventCreateValues,
  metaCapiDestinationRepository,
  metaCapiEventRepository,
  type OrderOccurrenceHolder,
  orderOccurrenceKeyOf,
} from "@chatbotx.io/database/repositories"
import type { MetaCapiEventModel } from "@chatbotx.io/database/types"
import {
  type AlreadySentResult,
  alreadySentOf,
  metaOrderOccurrence,
} from "../conversions/order-occurrence"
import { logger } from "../logger"
import type { MetaDestination } from "./destination"
import { findHeldKeys, type HeldKey } from "./replay-keys"
import { isSameRequestHash, type RequestHashes } from "./request-hash"
import { enqueueSendBulk } from "./send-queue"

/**
 * The run no longer owns the import (another worker took it over after this one
 * stalled): nothing of this batch was stored and the run must stop writing.
 */
export class ConversionImportRunLostError extends Error {
  constructor() {
    super("The import run was taken over by another worker")
    this.name = "ConversionImportRunLostError"
  }
}

/** Send jobs queued per round trip; a larger batch is queued in several. */
export const SEND_ENQUEUE_CHUNK = 100

/** One event to store: its idempotency key, its hashes, and the row built once the dataset is known. */
export type BulkEventRow = {
  sourceKey: string
  hashes: RequestHashes
  /** The key is one a caller can replay: it is kept in the ledger after the working row is pruned. */
  reserveKey: boolean
  toValues: (datasetId: string | null) => MetaCapiEventCreateValues
}

/**
 * What storing (or previewing) one row came to. `row` is the stored row (the one
 * that holds the key, for a replay or a conflict); null in a preview that found
 * none, or when the key is held only by the ledger (`originId` names the pruned event).
 */
export type BulkRowOutcome =
  | { status: "created"; row: MetaCapiEventModel | null }
  | {
      status: "replayed" | "conflict"
      row: MetaCapiEventModel | null
      originId: string | null
    }
  | {
      /** `oncePerOrder`: the order's event was already sent to this destination; nothing was stored. */
      status: "alreadySent"
      alreadySent: AlreadySentResult
    }
  | { status: "disconnected" }

/**
 * Classifies each row against the rows that already hold its `sourceKey`: a row
 * with the same request hash is a replay, any other is a conflict. A key
 * repeated inside the batch is resolved against the first occurrence.
 */
function classifyAgainst(input: {
  rows: readonly BulkEventRow[]
  inserted: ReadonlyMap<string, MetaCapiEventModel>
  existing: ReadonlyMap<string, HeldKey>
  alreadySent: ReadonlyMap<string, AlreadySentResult>
}): BulkRowOutcome[] {
  const claimed = new Set<string>()
  return input.rows.map((row): BulkRowOutcome => {
    const refused = input.alreadySent.get(row.sourceKey)
    if (refused) {
      return { status: "alreadySent", alreadySent: refused }
    }
    const insertedRow = input.inserted.get(row.sourceKey)
    if (insertedRow && !claimed.has(row.sourceKey)) {
      claimed.add(row.sourceKey)
      return { status: "created", row: insertedRow }
    }
    const held: HeldKey | undefined = insertedRow
      ? {
          row: insertedRow,
          originId: insertedRow.id,
          requestHash: insertedRow.requestHash,
        }
      : input.existing.get(row.sourceKey)
    return {
      status:
        held && isSameRequestHash(held.requestHash, row.hashes)
          ? "replayed"
          : "conflict",
      row: held?.row ?? null,
      originId: held?.originId ?? null,
    }
  })
}

function orderOccurrenceOf(input: {
  row: BulkEventRow
  dedup: OrderEventDedup
  metaResourceId: string
}) {
  const values = input.row.toValues(null)
  const target = metaOrderOccurrence({
    dedup: input.dedup,
    metaResourceId: input.metaResourceId,
    source: values.source,
    eventName: values.eventName,
    storeOrderId: values.storeOrderId,
  })
  return target && values.storeOrderId
    ? {
        target,
        key: {
          channel: values.channel,
          metaResourceId: target.metaResourceId,
          orderId: values.storeOrderId,
          eventType: target.eventType,
        },
      }
    : undefined
}

/** Queues the send job of every event still waiting to go out, `SEND_ENQUEUE_CHUNK` at a time. */
export async function enqueueWaiting(
  workspaceId: string,
  outcomes: readonly BulkRowOutcome[],
): Promise<void> {
  const waiting = new Map<string, MetaCapiEventModel>()
  for (const outcome of outcomes) {
    if (
      (outcome.status === "created" || outcome.status === "replayed") &&
      outcome.row?.capiStatus === "pending"
    ) {
      waiting.set(outcome.row.id, outcome.row)
    }
  }
  const events = [...waiting.values()]
  for (let from = 0; from < events.length; from += SEND_ENQUEUE_CHUNK) {
    const chunk = events.slice(from, from + SEND_ENQUEUE_CHUNK)
    try {
      await enqueueSendBulk(chunk)
    } catch (error) {
      // The rows stay pending: the sweeper redrives them.
      logger.error(
        { err: error, workspaceId, count: chunk.length },
        "Meta CAPI events stored but their send jobs could not be queued; the sweeper redrives them",
      )
    }
  }
}

/**
 * Stores a batch in ONE transaction: one shared advisory lock on the destination
 * (a disconnect cannot commit between the check and the inserts, and an insert
 * after the disconnect is refused), one multi-row insert that skips any
 * `sourceKey` already held, and one lookup of the keys that were skipped. The
 * send jobs are queued after the commit (a replay whose first attempt never got
 * its job is queued too).
 */
export async function storeEventRows(input: {
  workspaceId: string
  destination: MetaDestination
  rows: readonly BulkEventRow[]
  /**
   * A file import's run: the batch is stored only while that run still owns the
   * import, read under a share lock held to the commit, so a worker that stalled
   * and lost the import stores nothing (`ConversionImportRunLostError`).
   */
  fence?: { importId: string; claimToken: string }
}): Promise<BulkRowOutcome[]> {
  const { destination, rows } = input
  const outcomes = await db.transaction(
    async (tx): Promise<BulkRowOutcome[]> => {
      const lock = await metaCapiDestinationRepository.lockForCreate(
        {
          channel: destination.channel,
          workspaceId: input.workspaceId,
          integrationId: destination.integrationId,
        },
        tx,
      )
      if (!lock || lock.isDisconnected) {
        return rows.map(() => ({ status: "disconnected" }))
      }
      if (input.fence && !(await importRepository.holdsRun(input.fence, tx))) {
        throw new ConversionImportRunLostError()
      }
      const values = rows.map((row) => row.toValues(lock.datasetId))
      const reservedSourceKeys = new Set(
        rows.filter((row) => row.reserveKey).map((row) => row.sourceKey),
      )
      // An event of an order takes the `oncePerOrder` ledger in this transaction.
      const orderOccurrences = new Map(
        rows.flatMap((row) => {
          const occurrence = orderOccurrenceOf({
            row,
            dedup: lock.orderEventDedup,
            metaResourceId: lock.metaResourceId,
          })
          return occurrence ? [[row.sourceKey, occurrence.target] as const] : []
        }),
      )
      // A batch that takes no ledger (perSource, or no order in it) is the plain insert it always was.
      const stored =
        orderOccurrences.size === 0
          ? {
              inserted: await metaCapiEventRepository.insertManyIgnoreDuplicate(
                values,
                tx,
                { reservedSourceKeys },
              ),
              alreadySent: new Map<string, OrderOccurrenceHolder>(),
            }
          : await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
              values,
              tx,
              { reservedSourceKeys, orderOccurrences },
            )
      const inserted = new Map(
        stored.inserted.map((row) => [row.sourceKey, row]),
      )
      const alreadySent = new Map(
        [...stored.alreadySent].map(([key, holder]) => [
          key,
          alreadySentOf(holder),
        ]),
      )
      const existing = await findHeldKeys(
        {
          workspaceId: input.workspaceId,
          channel: destination.channel,
          sourceKeys: rows
            .map((row) => row.sourceKey)
            .filter((key) => !(inserted.has(key) || alreadySent.has(key))),
        },
        tx,
      )
      return classifyAgainst({ rows, inserted, existing, alreadySent })
    },
  )
  await enqueueWaiting(input.workspaceId, outcomes)
  return outcomes
}

/**
 * The same classification as `storeEventRows`, read-only: nothing is stored, queued or
 * reserved. With `oncePerOrder` a row whose order occurrence is already held is
 * `alreadySent`, as the store would answer. A later row in the batch naming the
 * same occurrence is also `alreadySent`.
 */
export async function previewEventRows(input: {
  workspaceId: string
  destination: MetaDestination
  rows: readonly BulkEventRow[]
  orderEventDedup: OrderEventDedup
}): Promise<BulkRowOutcome[]> {
  const existing = await findHeldKeys({
    workspaceId: input.workspaceId,
    channel: input.destination.channel,
    sourceKeys: input.rows.map((row) => row.sourceKey),
  })
  const seen = new Map<string, string>()
  const outcomes = input.rows.map((row): BulkRowOutcome => {
    const heldKey = existing.get(row.sourceKey)
    if (heldKey) {
      return {
        status: isSameRequestHash(heldKey.requestHash, row.hashes)
          ? "replayed"
          : "conflict",
        row: heldKey.row,
        originId: heldKey.originId,
      }
    }
    const earlier = seen.get(row.sourceKey)
    if (earlier !== undefined) {
      return {
        status: earlier === row.hashes.current ? "replayed" : "conflict",
        row: null,
        originId: null,
      }
    }
    seen.set(row.sourceKey, row.hashes.current)
    return { status: "created", row: null }
  })
  // Only a row the store would insert reaches the ledger (a replay never does).
  const held = await previewOrderOccurrences({
    ...input,
    rows: input.rows.filter((_, index) => outcomes[index].status === "created"),
  })
  return outcomes.map((outcome, index) => {
    const refused = held.get(input.rows[index].sourceKey)
    return outcome.status === "created" && refused
      ? { status: "alreadySent", alreadySent: refused }
      : outcome
  })
}

/** By source key, the rows of a preview whose order occurrence the ledger already holds. */
async function previewOrderOccurrences(input: {
  workspaceId: string
  destination: MetaDestination
  rows: readonly BulkEventRow[]
  orderEventDedup: OrderEventDedup
}): Promise<Map<string, AlreadySentResult>> {
  const keyed = input.rows.flatMap((row) => {
    const occurrence = orderOccurrenceOf({
      row,
      dedup: input.orderEventDedup,
      metaResourceId: input.destination.metaResourceId,
    })
    return occurrence ? [{ sourceKey: row.sourceKey, ...occurrence }] : []
  })
  if (keyed.length === 0) {
    return new Map()
  }
  const holders = await conversionOrderOccurrenceRepository.findBlockingHolders(
    {
      workspaceId: input.workspaceId,
      keys: keyed.map(({ key }) => key),
    },
  )
  const refused = new Map<string, AlreadySentResult>()
  const provisional = new Map<string, AlreadySentResult>()
  const seenSourceKeys = new Set<string>()
  for (const { sourceKey, key, target } of keyed) {
    // A repeated source key is the same event again: `classifyAgainst` answers it as a replay.
    if (seenSourceKeys.has(sourceKey)) {
      continue
    }
    seenSourceKeys.add(sourceKey)
    const occurrenceKey = orderOccurrenceKeyOf(key)
    const holder = holders.get(occurrenceKey)
    const earlier = provisional.get(occurrenceKey)
    if (holder) {
      refused.set(sourceKey, alreadySentOf(holder))
    } else if (earlier) {
      refused.set(sourceKey, earlier)
    } else {
      // An earlier event of this dry run holds it: nothing is stored, so there is no id to give.
      provisional.set(occurrenceKey, { by: target.source })
    }
  }
  return refused
}
