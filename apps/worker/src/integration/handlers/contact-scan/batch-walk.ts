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
  signal: AbortSignal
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
      ...(entry.contact.firstName
        ? { firstName: entry.contact.firstName }
        : {}),
      ...(entry.contact.lastName ? { lastName: entry.contact.lastName } : {}),
      ...(entry.contact.displayName
        ? { displayName: entry.contact.displayName }
        : {}),
      ...(entry.contact.sourceUsername
        ? { sourceUsername: entry.contact.sourceUsername }
        : {}),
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
 */
export const persist = async <Value>(
  deps: BatchWalkDeps,
  step: string,
  write: () => Promise<Value>,
): Promise<PersistOutcome<Value>> => {
  try {
    return { kind: "written", value: await write() }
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
  persist(deps, "storing the batch", () =>
    saveCheckpoint(deps, { ...checkpoint, batch }),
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
        return link
          ? {
              ...item,
              contactId: link.contactId,
              contactInboxId: link.contactInboxId,
            }
          : item
      }),
    },
  }
  const written = await persist(deps, "recording the import", () =>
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
  )
  if (written.kind !== "written") {
    return written
  }
  return written.value === 0
    ? { kind: "abandoned" }
    : { kind: "ok", checkpoint: next }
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
      const saved = await persist(deps, "saving the item", save)
      if (saved.kind !== "written") {
        return saved
      }
      if (!saved.value) {
        return { kind: "abandoned" }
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
        signal: deps.signal,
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
  const committed = await persist(deps, "committing the item", () =>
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
  )
  if (committed.kind !== "written") {
    return committed
  }
  if (!committed.value) {
    return { kind: "abandoned" }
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
  const marked = await persist(deps, "marking items done", () =>
    contactScanService.markScanItemsDone({
      runId: deps.runId,
      expect: deps.expect,
      conversationIds: items.map((item) => item.conversationId),
      ...options,
    }),
  )
  if (marked.kind !== "written") {
    return marked
  }
  if (!marked.value) {
    return { kind: "abandoned" }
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
  const withInbox = open.filter((item) => item.contactInboxId)
  let gaps = new Map<string, ContactInfoGaps>()
  if (withInbox.length > 0) {
    const found = await persist(deps, "looking up the contact gaps", () =>
      contactService.findEnrichableContactInfo({
        workspaceId: deps.workspaceId,
        inboxId: deps.context.inbox.id,
        contactInboxIds: withInbox.map((item) => item.contactInboxId as string),
      }),
    )
    if (found.kind !== "written") {
      return found
    }
    gaps = found.value
  }

  const nothingToFill = open.filter(
    (item) => !(item.contactInboxId && gaps.has(item.contactInboxId)),
  )
  const finishedMarked = await markDone(deps, checkpoint, nothingToFill)
  if (finishedMarked.kind !== "ok") {
    return finishedMarked
  }
  checkpoint = finishedMarked.checkpoint

  const toRead = open.filter(
    (item) => item.contactInboxId && gaps.has(item.contactInboxId),
  )
  for (const [index, item] of toRead.entries()) {
    if (
      checkpoint.discoveryRequests >=
      CONTACT_SCAN_PACING.maxDiscoveryRequestsPerRun
    ) {
      // The run's request budget is used: discovery stops for the rest of the
      // run, so every conversation left is marked done, not read, in ONE write.
      const skipped = await markDone(deps, checkpoint, toRead.slice(index), {
        coverageLimited: true,
      })
      return skipped.kind === "ok"
        ? { kind: "done", checkpoint: skipped.checkpoint }
        : skipped
    }
    const contactInboxId = item.contactInboxId as string
    const outcome = await readItem(
      deps,
      checkpoint,
      item,
      gaps.get(contactInboxId) as ContactInfoGaps,
      contactInboxId,
    )
    if (outcome.kind !== "done") {
      return outcome
    }
    checkpoint = outcome.checkpoint
  }
  return { kind: "done", checkpoint }
}
