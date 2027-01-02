import {
  bulkImportChannelContacts,
  contactScanService,
  contactService,
  quotaEnforcementService,
} from "@chatbotx.io/business"
import {
  CONTACT_INFO_DISCOVERY,
  type ContactInfoGaps,
  initialDiscoveryState,
  readDiscoveryPage,
} from "@chatbotx.io/business/contact-info-discovery"
import { CONTACT_SCAN_ERRORS } from "@chatbotx.io/business/contact-scan"
import {
  type ContactScanCheckpoint,
  type ContactScanCheckpointBatch,
  type ContactScanCheckpointItem,
  finishedContactScanCheckpointItem,
  supportsProfileSnapshot,
} from "@chatbotx.io/database/partials"
import type { CoexistRunWriteGuard } from "@chatbotx.io/database/repositories"
import type { InboxModel } from "@chatbotx.io/database/types"
import { logger } from "../../../lib/logger"
import { filterConversationWindow } from "../coexist/conversation-window"
import { enqueueProfileSnapshotJobs } from "../profile-snapshot/queue"
import type { ContactScanAdapter, ContactScanPage } from "./adapter"
import { CONTACT_SCAN_PACING, resolveScanPacing } from "./pacing"

/**
 * The part of an Automatic Customer Scan that finds the phone number and email
 * in a page's conversations. One provider page of conversations is a BATCH: it
 * is stored in the run's checkpoint, its contacts imported, then every
 * conversation that still lacks a phone or email has its messages read, one
 * provider request at a time, and is committed. Every step is a guarded write,
 * so a crash, a wait or a lost claim resumes exactly where the run stopped.
 */

type ScanAdapter = ContactScanAdapter<{ inbox: InboxModel }>

export type BatchWalkDeps = {
  adapter: ScanAdapter
  context: { inbox: InboxModel }
  runId: string
  workspaceId: string
  expect: CoexistRunWriteGuard
  /** The workspace's target country: reads a local phone number. */
  defaultCountry: string | null
  /** Epoch ms after which no provider request is started. */
  deadline: number
  /** Within-run watermark: conversations newer than this were walked by an earlier chunk. */
  frontier: Date | null
  /** Conversations at or older than this were imported by an earlier run. */
  ceiling: Date | null
  /** How long the provider asked to wait; every response may raise it, only a wait resets it. */
  pacing: { waitMs: number }
  ownerId: string | undefined
}

/** The batch ran to its end; `checkpoint` is what to carry on with. */
type BatchDone = { kind: "done"; checkpoint: ContactScanCheckpoint }

/** Stop here and continue the SAME page after `delayMs` (a wait or the chunk deadline). */
type BatchYield = { kind: "yield"; delayMs: number }

/** The run was handed back (`retryOrFail`) or ended; nothing more to do. */
export type BatchStopped = { kind: "stopped" }

/** The claim was lost or the run cancelled; nothing was written. */
type BatchAbandoned = { kind: "abandoned" }

/** What a batch step ended with: the caller acts on it, never on a thrown sentinel. */
export type BatchStepOutcome =
  | BatchDone
  | BatchYield
  | BatchStopped
  | BatchAbandoned

/** A step went through; `checkpoint` is what to carry on with. */
type BatchOk = { kind: "ok"; checkpoint: ContactScanCheckpoint }

/** What importing a batch's contacts ended with. */
type BatchImportOutcome = BatchOk | BatchStopped | BatchAbandoned

/** A durable write went through; `value` is what it returned. */
type Persisted<Value> = { kind: "written"; value: Value }

/** What `persist` ended with. */
export type PersistOutcome<Value> =
  | Persisted<Value>
  | BatchStopped
  | BatchAbandoned

type ContactImportResult = Awaited<ReturnType<typeof bulkImportChannelContacts>>

type ContactImportInput = Parameters<
  typeof bulkImportChannelContacts
>[0]["contacts"]

export const emptyCheckpoint = (): ContactScanCheckpoint => ({
  v: 1,
  batch: null,
  discoveryRequests: 0,
})

/** The batch of one listed page: what must survive a crash before it is imported. */
export const buildBatch = (input: {
  pageNumber: number
  page: ContactScanPage
  items: ContactScanPage["entries"]
  oldestProcessed: Date | null
  stopAll: boolean
}): ContactScanCheckpointBatch => ({
  pageNumber: input.pageNumber,
  nextCursor: input.page.after ?? null,
  oldestUpdatedAt: input.oldestProcessed?.toISOString() ?? null,
  stopAll: input.stopAll,
  imported: false,
  items: input.items.map((entry) => ({
    conversationId: entry.conversationId,
    sourceId: entry.contact.sourceId,
    // The window filter drops entries without a time, so every item has one.
    updatedAt: (entry.updatedAt as Date).toISOString(),
    contact: {
      sourceId: entry.contact.sourceId,
      firstName: entry.contact.firstName,
      lastName: entry.contact.lastName,
      displayName: entry.contact.displayName,
      sourceUsername: entry.contact.sourceUsername,
    },
    done: false,
  })),
})

/**
 * Hands the run back for a bounded retry of the SAME page (`retryOrFail`): the
 * last durable checkpoint stays, so nothing is listed, imported or counted twice.
 * When the hand-back itself throws, the job is abandoned instead (see below).
 */
const handBack = async (
  deps: BatchWalkDeps,
): Promise<BatchStopped | BatchAbandoned> => {
  let outcome: Awaited<ReturnType<typeof contactScanService.retryOrFail>>
  try {
    outcome = await contactScanService.retryOrFail({
      runId: deps.runId,
      expect: deps.expect,
      retryError: CONTACT_SCAN_ERRORS.pageImportFailed,
    })
  } catch (error) {
    // The database is failing for the hand-back too. Do NOT classify this as a
    // provider error (that would `finish(failed)` and clear the checkpoint):
    // abandon the job and leave the run `running` with its checkpoint. The
    // scheduler re-picks a `running` scan whose heartbeat is over an hour stale
    // (`pickDueRuns` via `contactScanService.pickDue`, bounded by
    // `CONTACT_SCAN_MAX_ATTEMPTS`), and the replay resumes from the checkpoint.
    logger.error(
      { err: error, runId: deps.runId },
      "[contact-scan] handing the run back failed — abandoning; the scheduler re-picks it once stale",
    )
    return { kind: "abandoned" }
  }
  if (outcome === null) {
    logger.warn(
      { runId: deps.runId },
      "[contact-scan] retry reset lost the claim — abandoning",
    )
  }
  return { kind: "stopped" }
}

/**
 * Runs a durable write of the batch walk. A throw here is a database failure,
 * not a provider one: it goes back for a bounded retry and never reaches the
 * provider-error classifier (which would fail the run and clear the batch).
 * A write that went through but says the run is no longer the caller's
 * (`stillOurs` is false: a takeover or a cancel) is `abandoned`.
 */
export const persist = async <Value>(
  deps: BatchWalkDeps,
  step: string,
  write: () => Promise<Value>,
  stillOurs: (value: Value) => boolean = () => true,
): Promise<PersistOutcome<Value>> => {
  try {
    const value = await write()
    return stillOurs(value) ? { kind: "written", value } : { kind: "abandoned" }
  } catch (error) {
    logger.error(
      { err: error, runId: deps.runId },
      `[contact-scan] ${step} threw — retrying this page`,
    )
    return handBack(deps)
  }
}

/**
 * Imports one page's contacts, counts the quota and queues profile snapshots.
 * An import that throws hands the run back for a retry of the same page.
 *
 * @returns the import result, or `null` when the run was handed back (or
 * abandoned because the hand-back failed too).
 */
export const importPageContacts = async (
  deps: BatchWalkDeps,
  input: { contacts: ContactImportInput; pageNumber: number },
): Promise<ContactImportResult | null> => {
  const { runId, workspaceId, context } = deps
  let result: ContactImportResult
  try {
    result = await bulkImportChannelContacts({
      captureProfileSnapshot: supportsProfileSnapshot(context.inbox.channel),
      inbox: context.inbox,
      workspaceId,
      contacts: input.contacts,
    })
  } catch (error) {
    logger.error(
      { err: error, runId, pageNumber: input.pageNumber },
      "[contact-scan] bulk import threw — retrying this page",
    )
    await handBack(deps)
    return null
  }

  // The contacts are committed. Quota accounting and avatars are best effort
  // and never fail or skip the page.
  if (result.importedContacts > 0 && deps.ownerId) {
    await quotaEnforcementService
      .incrementBy({
        userId: deps.ownerId,
        metric: "contacts",
        count: result.importedContacts,
      })
      .catch((error) => {
        logger.error(
          { err: error, runId, pageNumber: input.pageNumber },
          "[contact-scan] quota increment failed — continuing (info-only)",
        )
      })
  }
  if (
    supportsProfileSnapshot(context.inbox.channel) &&
    result.newContactInboxIds.size
  ) {
    await enqueueProfileSnapshotJobs({
      contactInboxIds: [...result.newContactInboxIds.values()].map(
        (link) => link.contactInboxId,
      ),
      inboxId: context.inbox.id,
      workspaceId,
    }).catch((err) => {
      logger.warn(
        { err, inboxId: context.inbox.id, workspaceId },
        "[contact-scan] Profile snapshot enqueue failed; recovery will retry",
      )
    })
  }
  return result
}

/** Guarded write of the checkpoint; `false` when the run is no longer ours. */
const saveCheckpoint = async (
  deps: BatchWalkDeps,
  checkpoint: ContactScanCheckpoint,
): Promise<boolean> => {
  const rows = await contactScanService.updateProgress({
    runId: deps.runId,
    fields: {
      progressCheckpoint: checkpoint,
      lastHeartbeatAt: new Date(),
      // A saved step ends any run of failures, as a finished page always did.
      currentError: null,
      attempts: 1,
    },
    expect: deps.expect,
  })
  return rows > 0
}

export const storeBatch = (
  deps: BatchWalkDeps,
  checkpoint: ContactScanCheckpoint,
  batch: ContactScanCheckpointBatch,
): Promise<PersistOutcome<boolean>> =>
  persist(
    deps,
    "storing the batch",
    () => saveCheckpoint(deps, { ...checkpoint, batch }),
    (kept) => kept,
  )

/**
 * Imports the batch's contacts (once), counts the quota, queues profile
 * snapshots, and records `imported` with each item's contact inbox in ONE
 * guarded write. A failure of the import or of that write hands the run back
 * for a retry of the same page: the batch is still stored, so nothing is listed
 * twice.
 */
const importBatch = async (
  deps: BatchWalkDeps,
  checkpoint: ContactScanCheckpoint,
  batch: ContactScanCheckpointBatch,
): Promise<BatchImportOutcome> => {
  if (batch.imported || batch.items.length === 0) {
    return { kind: "ok", checkpoint }
  }
  const result = await importPageContacts(deps, {
    contacts: batch.items.flatMap((item) =>
      item.contact ? [item.contact] : [],
    ),
    pageNumber: batch.pageNumber,
  })
  if (!result) {
    return { kind: "stopped" }
  }

  const next: ContactScanCheckpoint = {
    ...checkpoint,
    batch: {
      ...batch,
      imported: true,
      items: batch.items.map((item) => {
        const link = result.contactInboxIds.get(item.sourceId)
        return link ? { ...item, contactInboxId: link.contactInboxId } : item
      }),
    },
  }
  const written = await persist(
    deps,
    "recording the import",
    () =>
      contactScanService.incrementProgress({
        runId: deps.runId,
        increments: {
          importedContactCount: result.importedContacts,
          skippedCount: result.skippedContacts,
        },
        fields: {
          progressCheckpoint: next,
          currentStep: `page ${batch.pageNumber} imported`,
          currentError: null,
          attempts: 1,
          lastHeartbeatAt: new Date(),
        },
        expect: deps.expect,
      }),
    (rows) => rows > 0,
  )
  return written.kind === "written" ? { kind: "ok", checkpoint: next } : written
}

const withItem = (
  checkpoint: ContactScanCheckpoint,
  item: ContactScanCheckpointItem,
): ContactScanCheckpoint =>
  checkpoint.batch
    ? {
        ...checkpoint,
        batch: {
          ...checkpoint.batch,
          items: checkpoint.batch.items.map((candidate) =>
            candidate.conversationId === item.conversationId ? item : candidate,
          ),
        },
      }
    : checkpoint

/**
 * Reads one conversation's messages page by page until the discovery policy
 * stops, the page cap or the run's request budget is used, or the provider
 * says the thread is gone, then commits the item. A successful response is
 * always consumed: pacing only delays the NEXT request. On a wait or the chunk
 * deadline the item's cursor and state are saved in one guarded write.
 */
const readItem = async (
  deps: BatchWalkDeps,
  start: ContactScanCheckpoint,
  startItem: ContactScanCheckpointItem,
  gaps: ContactInfoGaps,
  contactInboxId: string,
): Promise<BatchStepOutcome> => {
  const { adapter, context, runId } = deps
  let checkpoint = start
  let item = startItem
  let dirty = false
  const cutoff = new Date(
    Date.parse(item.updatedAt) - CONTACT_INFO_DISCOVERY.windowMs,
  )

  const save = async (): Promise<boolean> => {
    checkpoint = withItem(checkpoint, item)
    const kept = await saveCheckpoint(deps, checkpoint)
    dirty = !kept
    return kept
  }

  while (true) {
    if (
      checkpoint.discoveryRequests >=
      CONTACT_SCAN_PACING.maxDiscoveryRequestsPerRun
    ) {
      // The run's request budget is used: the scan goes on importing, this
      // conversation is not read (any more).
      item = { ...item, coverageLimited: true }
      break
    }
    if (deps.pacing.waitMs > 0 || Date.now() >= deps.deadline) {
      const saved = await persist(deps, "saving the item", save, (kept) => kept)
      if (saved.kind !== "written") {
        return saved
      }
      const delayMs =
        deps.pacing.waitMs > 0
          ? deps.pacing.waitMs
          : CONTACT_SCAN_PACING.chunkGapMs
      return { kind: "yield", delayMs }
    }

    let page: Awaited<ReturnType<typeof adapter.readMessagePage>>
    try {
      page = await adapter.readMessagePage({
        context,
        conversationId: item.conversationId,
        peerId: item.sourceId,
        cursor: item.messageCursor,
      })
    } catch (error) {
      if (adapter.isConversationUnavailable({ error, context })) {
        logger.warn(
          { runId, conversationId: item.conversationId },
          "[contact-scan] conversation is unavailable — counted as limited coverage",
        )
        item = { ...item, coverageLimited: true }
        break
      }
      if (dirty) {
        await save().catch((saveError: unknown) => {
          logger.warn(
            { err: saveError, runId },
            "[contact-scan] saving the item before a provider error failed",
          )
        })
      }
      throw error
    }

    checkpoint = {
      ...checkpoint,
      discoveryRequests: checkpoint.discoveryRequests + 1,
    }
    deps.pacing.waitMs = resolveScanPacing({ signal: page.usageSignal })
    const read = readDiscoveryPage({
      state: item.discovery ?? initialDiscoveryState(),
      rows: page.rows,
      cutoff,
      gaps,
      defaultCountry: deps.defaultCountry,
    })
    const seenCursors = item.seenCursors ?? []
    const repeated =
      page.after !== undefined && seenCursors.includes(page.after)
    const pagesRead = (item.pagesRead ?? 0) + 1
    const capReached =
      pagesRead >= CONTACT_SCAN_PACING.maxMessagePagesPerConversation
    const hasMore = page.after !== undefined && read.wantsMore
    const cursorLeft = hasMore && (repeated || capReached)
    item = {
      ...item,
      discovery: read.state,
      pagesRead,
      messageCursor: page.after,
      seenCursors: page.after ? [...seenCursors, page.after] : seenCursors,
      coverageLimited:
        Boolean(item.coverageLimited) || !page.complete || cursorLeft,
    }
    dirty = true
    if (!hasMore || cursorLeft) {
      break
    }
  }

  // One write finishes the conversation: the commit stores the contact info,
  // the counters, the item as done and the run-wide request count together.
  const committed = await persist(
    deps,
    "committing the item",
    () =>
      contactScanService.commitScanItem({
        runId,
        expect: deps.expect,
        workspaceId: deps.workspaceId,
        inboxId: context.inbox.id,
        contactInboxId,
        conversationId: item.conversationId,
        found: item.discovery?.found ?? {},
        coverageLimited: Boolean(item.coverageLimited),
        discoveryRequests: checkpoint.discoveryRequests,
      }),
    (ours) => ours,
  )
  if (committed.kind !== "written") {
    return committed
  }
  return {
    kind: "done",
    checkpoint: withItem(checkpoint, finishedContactScanCheckpointItem(item)),
  }
}

/** Marks items done in ONE guarded write; the checkpoint comes back with them done. */
const markDone = async (
  deps: BatchWalkDeps,
  checkpoint: ContactScanCheckpoint,
  items: ContactScanCheckpointItem[],
  options: { coverageLimited?: boolean } = {},
): Promise<BatchOk | BatchStopped | BatchAbandoned> => {
  if (items.length === 0) {
    return { kind: "ok", checkpoint }
  }
  const marked = await persist(
    deps,
    "marking items done",
    () =>
      contactScanService.markScanItemsDone({
        runId: deps.runId,
        expect: deps.expect,
        conversationIds: items.map((item) => item.conversationId),
        ...options,
      }),
    (ours) => ours,
  )
  if (marked.kind !== "written") {
    return marked
  }
  return {
    kind: "ok",
    checkpoint: items.reduce(
      (next, item) => withItem(next, finishedContactScanCheckpointItem(item)),
      checkpoint,
    ),
  }
}

/**
 * Drives the stored batch to its end: import, one gap lookup, the items with
 * nothing to fill marked done in one write, then each remaining item read and
 * committed. Resumable at any point: every step reads its state from the
 * checkpoint it was handed.
 */
export const runBatch = async (
  deps: BatchWalkDeps,
  start: ContactScanCheckpoint,
): Promise<BatchStepOutcome> => {
  const batch = start.batch
  if (!batch) {
    return { kind: "done", checkpoint: start }
  }
  const imported = await importBatch(deps, start, batch)
  if (imported.kind !== "ok") {
    return imported
  }
  let checkpoint = imported.checkpoint

  const open = (checkpoint.batch?.items ?? []).filter((item) => !item.done)
  const withInbox = open.flatMap((item) =>
    item.contactInboxId ? [{ item, contactInboxId: item.contactInboxId }] : [],
  )
  let gaps = new Map<string, ContactInfoGaps>()
  if (withInbox.length > 0) {
    const found = await persist(deps, "looking up the contact gaps", () =>
      contactService.findEnrichableContactInfo({
        workspaceId: deps.workspaceId,
        inboxId: deps.context.inbox.id,
        contactInboxIds: withInbox.map((entry) => entry.contactInboxId),
      }),
    )
    if (found.kind !== "written") {
      return found
    }
    gaps = found.value
  }

  // One pass splits the open items: the ones with nothing to fill, and the ones
  // to read (each with its contact inbox and what it lacks).
  const nothingToFill: ContactScanCheckpointItem[] = []
  const toRead: Array<{
    item: ContactScanCheckpointItem
    contactInboxId: string
    itemGaps: ContactInfoGaps
  }> = []
  for (const item of open) {
    const itemGaps = item.contactInboxId
      ? gaps.get(item.contactInboxId)
      : undefined
    if (item.contactInboxId && itemGaps) {
      toRead.push({ item, contactInboxId: item.contactInboxId, itemGaps })
    } else {
      nothingToFill.push(item)
    }
  }
  const finishedMarked = await markDone(deps, checkpoint, nothingToFill)
  if (finishedMarked.kind !== "ok") {
    return finishedMarked
  }
  checkpoint = finishedMarked.checkpoint

  for (const [index, entry] of toRead.entries()) {
    if (
      checkpoint.discoveryRequests >=
      CONTACT_SCAN_PACING.maxDiscoveryRequestsPerRun
    ) {
      // The run's request budget is used: discovery stops for the rest of the
      // run, so every conversation left is marked done, not read, in ONE write.
      const skipped = await markDone(
        deps,
        checkpoint,
        toRead.slice(index).map((left) => left.item),
        { coverageLimited: true },
      )
      return skipped.kind === "ok"
        ? { kind: "done", checkpoint: skipped.checkpoint }
        : skipped
    }
    const outcome = await readItem(
      deps,
      checkpoint,
      entry.item,
      entry.itemGaps,
      entry.contactInboxId,
    )
    if (outcome.kind !== "done") {
      return outcome
    }
    checkpoint = outcome.checkpoint
  }
  return { kind: "done", checkpoint }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

/** Where the page walk of this job stands; the plain and the discovery walk share it. */
export type WalkState = {
  cursor: string | undefined
  pageNumber: number
  /** The oldest conversation time walked so far: the next watermark. */
  oldestProcessed: Date | null
  /** Pages listed in THIS job. */
  pagesInChunk: number
  /** Only the FIRST page fetch of a job may recover from a rejected resume cursor. */
  cursorRecoveryAvailable: boolean
  /** The walk restarted from page 1, so a later page number may repeat one used earlier. */
  walkRestarted: boolean
  /** The stored batch of a discovery run (empty for the plain walk). */
  checkpoint: ContactScanCheckpoint
}

/** A page of conversations was listed. */
type PageListed = { kind: "listed"; page: ContactScanPage }

/** The provider rejected the resume cursor: the walk starts again from page 1. */
type WalkRestarted = { kind: "restarted" }

/**
 * Lists the next page of conversations (after the pause between pages). A
 * resume cursor the provider REJECTS is cleared once and the walk restarts from
 * page 1; a rate limit or a transient failure says nothing about the cursor, so
 * it is rethrown for the provider-error classification.
 */
export const listNextPage = async (
  deps: BatchWalkDeps,
  walk: WalkState,
  limit?: number,
): Promise<PageListed | WalkRestarted | BatchAbandoned> => {
  const { adapter, context, runId } = deps
  if (walk.pagesInChunk > 0) {
    await sleep(CONTACT_SCAN_PACING.pageGapMs)
  }
  walk.pageNumber += 1
  let page: ContactScanPage
  try {
    page = await adapter.listPage({
      context,
      cursor: walk.cursor,
      ...(limit === undefined ? {} : { limit }),
    })
  } catch (error) {
    const failure = adapter.classifyError({ error, context })
    if (
      walk.cursorRecoveryAvailable &&
      failure !== "retryable" &&
      failure !== "rateLimited"
    ) {
      walk.cursorRecoveryAvailable = false
      const clearedRows = await contactScanService.updateProgress({
        runId,
        fields: { resumeCursor: null },
        expect: deps.expect,
      })
      if (clearedRows === 0) {
        return { kind: "abandoned" }
      }
      logger.warn(
        { runId, error },
        "[contact-scan] persisted resumeCursor rejected — restarting from page 1",
      )
      walk.cursor = undefined
      walk.pageNumber = 0
      walk.walkRestarted = true
      return { kind: "restarted" }
    }
    throw error
  }
  walk.cursorRecoveryAvailable = false
  walk.pagesInChunk += 1
  return { kind: "listed", page }
}

/** Continue this page or the next one in a later job, after `delayMs`. */
type DiscoveryLater = { kind: "later"; delayMs: number; samePage: boolean }

/** The page was walked to its end; the walk goes on with the next one. */
type DiscoveryNext = { kind: "next" }

/**
 * One page of a discovery run: continue the stored batch or list and store a
 * new one, drive it to its end (`runBatch`), and end the page in one guarded
 * write (which ends the run on the last page).
 */
export const walkDiscoveryPage = async (
  deps: BatchWalkDeps,
  walk: WalkState,
): Promise<DiscoveryNext | DiscoveryLater | BatchStopped | BatchAbandoned> => {
  const { runId } = deps
  const stored = walk.checkpoint.batch
  if (stored) {
    // A batch stored by an earlier job (or a yielded one) is continued, not listed again.
    walk.pageNumber = stored.pageNumber
    walk.cursorRecoveryAvailable = false
  } else {
    const listed = await listNextPage(
      deps,
      walk,
      CONTACT_SCAN_PACING.conversationsPerPage,
    )
    if (listed.kind === "restarted") {
      return { kind: "next" }
    }
    if (listed.kind === "abandoned") {
      return listed
    }
    const window = filterConversationWindow({
      items: listed.page.entries,
      getUpdatedAt: (entry) => entry.updatedAt,
      frontier: deps.frontier,
      ceiling: deps.ceiling,
      currentOldest: walk.oldestProcessed,
    })
    deps.pacing.waitMs = resolveScanPacing({ signal: listed.page.usageSignal })
    const batch = buildBatch({
      pageNumber: walk.pageNumber,
      page: listed.page,
      items: window.itemsToProcess,
      oldestProcessed: window.oldestProcessed,
      stopAll: window.stopAll,
    })
    const saved = await storeBatch(deps, walk.checkpoint, batch)
    if (saved.kind !== "written") {
      return saved
    }
    walk.checkpoint = { ...walk.checkpoint, batch }
  }

  const step = await runBatch(deps, walk.checkpoint)
  if (step.kind === "yield") {
    return { kind: "later", delayMs: step.delayMs, samePage: true }
  }
  if (step.kind !== "done") {
    return step
  }
  const finished = step.checkpoint.batch
  if (!finished) {
    throw new Error("Contact scan batch finished without a batch")
  }
  const terminal = finished.stopAll || !finished.nextCursor
  const ended = await persist(
    deps,
    "ending the page",
    () =>
      contactScanService.completePage({
        runId,
        expect: deps.expect,
        resumeCursor: finished.nextCursor,
        lastSyncedAt: finished.oldestUpdatedAt
          ? new Date(finished.oldestUpdatedAt)
          : undefined,
        currentPageNumber: finished.pageNumber,
        terminal,
      }),
    (status) => status !== null,
  )
  if (ended.kind !== "written") {
    return ended
  }
  if (terminal) {
    logger.info({ runId, status: ended.value }, "[contact-scan] run complete")
    return { kind: "stopped" }
  }
  walk.checkpoint = { ...step.checkpoint, batch: null }
  if (finished.oldestUpdatedAt) {
    walk.oldestProcessed = new Date(finished.oldestUpdatedAt)
  }
  walk.cursor = finished.nextCursor ?? undefined
  return deps.pacing.waitMs > 0
    ? { kind: "later", delayMs: deps.pacing.waitMs, samePage: false }
    : { kind: "next" }
}
