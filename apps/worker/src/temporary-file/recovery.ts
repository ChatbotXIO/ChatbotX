import {
  reconcileTemporaryFile,
  runTemporaryFileExclusive,
  temporaryFileJobId,
  temporaryFileService,
  withBlockedOwnerGuard,
} from "@chatbotx.io/business"
import type {
  TemporaryFileErrorCode,
  TemporaryFileStatus,
} from "@chatbotx.io/database/partials"
import type { TemporaryFileSweepCursor } from "@chatbotx.io/database/repositories"
import type { TemporaryFileModel } from "@chatbotx.io/database/types"
import {
  enqueueTemporaryFileDelivery,
  getTemporaryFileDeliveryJobState,
  type TemporaryFileDeliveryJobState,
} from "@chatbotx.io/worker-config"
import { logger } from "../lib/logger"
import { runSweepExclusive } from "../lib/sweep-exclusive"
import { temporaryFileDestinations } from "./destinations"
import { forEachSweepRow } from "./sweep-pages"

const LOCK_KEY = "schedule:recover-temporary-files"
/** The lock renews while a run works; this only bounds a crashed holder (shorter than the 5 minute cadence). */
const LOCK_TIMEOUT_SECONDS = 240

type FileAction = (row: TemporaryFileModel) => Promise<void>

/** `awaitingUpload` past its allowance: the browser never finished. */
const expireAwaiting: FileAction = async (row) => {
  await temporaryFileService.end(
    row,
    { status: "expired" },
    temporaryFileDestinations[row.purpose].policy,
  )
}

/** The enqueue itself never happened: no attempt was used, so a new generation is queued. */
const enqueueAgain: FileAction = async (row) => {
  const { policy } = temporaryFileDestinations[row.purpose]
  const bumped = await temporaryFileService.bumpEnqueueGeneration(row, policy)
  if (!bumped) {
    // A retry or another pass moved the row; that one enqueues.
    return
  }
  await enqueueTemporaryFileDelivery({
    jobId: temporaryFileJobId(bumped.id, bumped.enqueueGeneration),
    workspaceId: bumped.workspaceId,
    inboxId: bumped.inboxId,
    uploadId: bumped.id,
  })
}

/** The job ran out of attempts without settling the row. Never re-sent: a new try is a new upload. */
const failExhausted: FileAction = async (row) => {
  await failFile(row, "retriesExhausted")
}

const leaveAlone: FileAction = () => Promise.resolve()

/**
 * What a stale `queued` row needs, by its job's state. A job still waiting,
 * running or backing off will settle the row. A finished job that left the row
 * `queued` was a blocked owner's no-op: its id is kept for a day, after which
 * the job is missing and is queued again.
 */
const STALE_QUEUED_ACTION: Record<TemporaryFileDeliveryJobState, FileAction> = {
  missing: enqueueAgain,
  failed: failExhausted,
  live: leaveAlone,
  completed: leaveAlone,
}

const recoverStaleQueued: FileAction = async (row) => {
  const state = await getTemporaryFileDeliveryJobState(
    temporaryFileJobId(row.id, row.enqueueGeneration),
  )
  await STALE_QUEUED_ACTION[state](row)
}

const failFile = async (
  row: TemporaryFileModel,
  errorCode: TemporaryFileErrorCode,
): Promise<void> => {
  await temporaryFileService.end(
    row,
    { status: "failed", errorCode },
    temporaryFileDestinations[row.purpose].policy,
  )
}

/**
 * The target cannot be reached. A `processing` row may already be at the
 * destination, so it becomes `outcomeUnknown`, not `failed`; a row that was never
 * sent (`awaitingUpload`, `queued`) fails as `targetUnavailable`. Storage is cleaned either way.
 */
const endWithoutTarget: FileAction = async (row) => {
  if (row.status === "processing") {
    await temporaryFileService.end(
      row,
      { status: "outcomeUnknown" },
      temporaryFileDestinations[row.purpose].policy,
    )
    return
  }
  await failFile(row, "targetUnavailable")
}

/**
 * An expired lease means an earlier attempt may have reached the destination, so
 * the file is never sent again: the destination is asked what it holds under the
 * file's name (one match is `succeeded`, none is `outcomeUnknown`). Under the
 * file's lock, so a live attempt that overran its lease is not reconciled
 * underneath itself.
 */
const reconcileExpiredLease: FileAction = async (row) => {
  await withBlockedOwnerGuard(row.workspaceId, async () => {
    await runTemporaryFileExclusive(row.id, async () => {
      const destination = temporaryFileDestinations[row.purpose]
      const target = await destination.findTarget({
        workspaceId: row.workspaceId,
        inboxId: row.inboxId ?? undefined,
      })
      if (!target) {
        await endWithoutTarget(row)
        return
      }
      await reconcileTemporaryFile(destination, target, row)
    })
  })
}

/** What each unfinished status needs once its `nextActionAt` is due. */
const DUE_ACTION: Partial<Record<TemporaryFileStatus, FileAction>> = {
  awaitingUpload: expireAwaiting,
  queued: recoverStaleQueued,
  processing: reconcileExpiredLease,
}

/**
 * The row's next action moves one recovery delay on before anything else, so a
 * row the sweep leaves alone (a live job, a blocked owner, a failed lookup) stops
 * heading every run and cannot starve the rows behind it; an action that settles
 * the row sets its own deadlines. A row of an inbox-scoped purpose whose inbox
 * is gone (the inbox delete only nulls `inboxId`) can no longer run.
 */
const recoverDue: FileAction = async (row) => {
  const destination = temporaryFileDestinations[row.purpose]
  await temporaryFileService.postpone(row, destination.policy)
  if (destination.ownerScope === "inbox" && !row.inboxId) {
    await endWithoutTarget(row)
    return
  }
  await DUE_ACTION[row.status]?.(row)
}

/**
 * Every 5 minutes (`register-schedules.ts`): reads the files whose next action
 * is due, oldest first, at one cutoff for the whole run: expires uploads the
 * browser never finished, queues again a file whose job was never added, fails
 * one whose job ran out of attempts, and reconciles an attempt whose lease
 * expired. Bounded pages; a failure on one row is logged and the sweep goes on.
 */
export async function recoverTemporaryFiles(): Promise<void> {
  await runSweepExclusive(LOCK_KEY, LOCK_TIMEOUT_SECONDS, async () => {
    const now = new Date()
    const visited = await forEachSweepRow<TemporaryFileSweepCursor>(
      (page) => temporaryFileService.listDue({ ...page, now }),
      recoverDue,
    )
    if (visited > 0) {
      logger.info({ visited }, "recoverTemporaryFiles: rows visited")
    }
  })
}
