import type { Readable } from "node:stream"
import {
  completeDeliveredTemporaryFile,
  reconcileTemporaryFile,
  runTemporaryFileExclusive,
  type TemporaryFileDestination,
  type TemporaryFileFailureClass,
  type TemporaryFilePolicy,
  temporaryFileService,
  withBlockedOwnerGuard,
} from "@chatbotx.io/business"
import type { TemporaryFileErrorCode } from "@chatbotx.io/database/partials"
import type { TemporaryFileModel } from "@chatbotx.io/database/types"
import { uploader } from "@chatbotx.io/filesystem"
import {
  TemporaryFileDeliveryJobAction,
  type TemporaryFileDeliveryJobData,
  type TemporaryFileDeliveryJobUpload,
} from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { logger } from "../lib/logger"
import { runJobWithAuditContext } from "../lib/run-job-with-audit-context"
import { guardStreamBytes } from "./byte-guard"
import { temporaryFileDestinations } from "./destinations"
import { DeliveryFailedError, DeliveryRetryError } from "./errors"

/** Which try of the job this is; BullMQ retries keep the job, so the budget is shared. */
type DeliveryAttempt = { attemptsMade: number; maxAttempts: number }

/** What a claimed file needs while it is delivered. */
type ClaimedFile = {
  attempt: DeliveryAttempt
  claimed: TemporaryFileModel
  destination: TemporaryFileDestination
  target: unknown
}

type FailureSettlement = (context: ClaimedFile, error: unknown) => Promise<void>

/** S3's answer to the `IfMatch` read, by status: the object changed (412) or is gone (404). */
const STORED_OBJECT_REJECTION_BY_STATUS: Readonly<
  Record<number, TemporaryFileErrorCode>
> = {
  412: "fileChanged",
  404: "objectMissing",
}

const storedObjectRejection = (
  error: unknown,
): TemporaryFileErrorCode | undefined => {
  const status = (error as { $metadata?: { httpStatusCode?: number } } | null)
    ?.$metadata?.httpStatusCode
  return status === undefined
    ? undefined
    : STORED_OBJECT_REJECTION_BY_STATUS[status]
}

/** Final failure: the row is `failed` and its object cleaned, the job ends without a retry. */
const failPermanently = async (
  row: TemporaryFileModel,
  errorCode: TemporaryFileErrorCode,
): Promise<void> => {
  const failed = await temporaryFileService.end(
    row,
    { status: "failed", errorCode },
    temporaryFileDestinations[row.purpose].policy,
  )
  if (!failed) {
    // A sweep settled the row first.
    return
  }
  throw new DeliveryFailedError(errorCode)
}

/** The requeue is one row write; a brief database blip must not strand the row in `processing`. */
const REQUEUE_ATTEMPTS = 3
const REQUEUE_RETRY_DELAY_MS = 1000

/**
 * A job that threw here would be retried by BullMQ against a row still
 * `processing` (not `queued`), skip it, and leave it to the lease sweep, which
 * cannot tell "never sent" from "maybe sent" and settles it `outcomeUnknown`.
 * So the write is tried a few times first.
 */
const requeueWithRetry = async (
  claimed: TemporaryFileModel,
  policy: TemporaryFilePolicy,
): Promise<TemporaryFileModel | null> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await temporaryFileService.requeue(claimed, policy)
    } catch (err) {
      if (attempt >= REQUEUE_ATTEMPTS) {
        throw err
      }
      logger.warn(
        { err, uploadId: claimed.id, attempt },
        "Could not return a temporary file to queued; trying again",
      )
      await new Promise((resolve) =>
        setTimeout(resolve, REQUEUE_RETRY_DELAY_MS),
      )
    }
  }
}

/**
 * Nothing reached the destination: the row goes back to `queued` and the job throws so
 * BullMQ retries it. On the last attempt the row fails instead; a row that is
 * `queued` with its job failed is never re-sent either. A requeue that finds the
 * row already moved on (a sweep settled it) ends the job quietly.
 */
const retryOrExhaust: FailureSettlement = async (
  { attempt, claimed, destination },
  error,
) => {
  if (attempt.attemptsMade + 1 >= attempt.maxAttempts) {
    await failPermanently(claimed, "retriesExhausted")
    return
  }
  if (await requeueWithRetry(claimed, destination.policy)) {
    throw new DeliveryRetryError({ cause: error })
  }
}

/**
 * The destination may have stored the file: it is never sent again. The
 * destination is asked what it holds under the file's key instead: one match
 * completes the row, none makes it `outcomeUnknown`. A failed lookup leaves the
 * row `processing` for the sweep that reconciles an expired lease.
 */
const reconcileUnknownOutcome: FailureSettlement = async (
  { claimed, destination, target },
  error,
) => {
  logger.warn(
    { err: error, uploadId: claimed.id },
    "Temporary file delivery may have been applied; reconciling",
  )
  try {
    await reconcileTemporaryFile(destination, target, claimed)
  } catch (err) {
    logger.warn(
      { err, uploadId: claimed.id },
      "Could not reconcile a temporary file delivery; the lease sweep retries",
    )
  }
}

/** One settlement per failure class (see `TemporaryFileFailureClass`). */
const FAILURE_SETTLEMENTS: Record<
  TemporaryFileFailureClass,
  FailureSettlement
> = {
  notApplied: retryOrExhaust,
  maybeApplied: reconcileUnknownOutcome,
  rejected: ({ claimed }) => failPermanently(claimed, "contentRejected"),
  refused: ({ claimed, destination }, error) =>
    failPermanently(claimed, destination.refusalErrorCode(error)),
}

/** The object, read `IfMatch` the ETag it was verified at: a replaced file is never read. */
const openStoredObject = async (row: TemporaryFileModel): Promise<Readable> => {
  const { stream } = await uploader.getObjectStream(row.storagePath, {
    ifMatch: row.storageETag ?? undefined,
  })
  return stream
}

/**
 * The one call that sends the file. Returns the destination's file id, or `undefined` once
 * a failure has been settled (which may throw the retry or final error).
 */
const deliverOrSettle = async (
  context: ClaimedFile,
  source: Readable,
): Promise<string | undefined> => {
  const { claimed, destination, target } = context
  const bytes = guardStreamBytes(source, Number(claimed.sizeBytes))
  try {
    return await destination.deliver({
      target,
      file: claimed,
      content: bytes.content,
    })
  } catch (error) {
    if (bytes.violation()) {
      await failPermanently(claimed, "sizeMismatch")
      return
    }
    const failureClass = destination.classifyFailure(error)
    // Only an unknown outcome is overridden: a failed source read means the body
    // was cut short, so nothing applied. An answered refusal keeps its own
    // settlement, even though the destination answering early also cancels the body.
    const settle =
      failureClass === "maybeApplied" && bytes.sourceFailed()
        ? retryOrExhaust
        : FAILURE_SETTLEMENTS[failureClass]
    await settle(context, error)
    return
  } finally {
    bytes.content.destroy()
    source.destroy()
  }
}

/** Streams the object to the destination and settles the row from the answer. The file is never held in memory. */
const deliverClaimedFile = async (context: ClaimedFile): Promise<void> => {
  const { claimed } = context
  let source: Readable
  try {
    source = await openStoredObject(claimed)
  } catch (error) {
    const rejection = storedObjectRejection(error)
    if (rejection) {
      await failPermanently(claimed, rejection)
      return
    }
    // Nothing was sent: a storage hiccup is retried.
    await retryOrExhaust(context, error)
    return
  }
  const fileId = await deliverOrSettle(context, source)
  if (fileId === undefined) {
    return
  }
  const completed = await completeDeliveredTemporaryFile(
    context.destination,
    claimed,
    fileId,
  )
  if (!completed) {
    logger.warn(
      { uploadId: claimed.id },
      "A temporary file delivery finished after its lease was settled; the status check reconciles it",
    )
  }
}

const runUpload = async (
  data: TemporaryFileDeliveryJobUpload["data"],
  attempt: DeliveryAttempt,
): Promise<void> => {
  const row = await temporaryFileService.findForJob(data)
  if (row?.status !== "queued") {
    // Gone, foreign to this inbox, or already settled: a duplicate or stale job.
    logger.info(
      { uploadId: data.uploadId, status: row?.status },
      "Temporary file delivery job skipped: the row is not queued",
    )
    return
  }
  const destination = temporaryFileDestinations[row.purpose]
  const target = await destination.findTarget({
    workspaceId: data.workspaceId,
    inboxId: data.inboxId ?? undefined,
  })
  if (!target) {
    await failPermanently(row, "targetUnavailable")
    return
  }
  const claimed = await temporaryFileService.claim(row, destination.policy)
  if (!claimed) {
    return
  }
  await deliverClaimedFile({ attempt, claimed, destination, target })
}

/**
 * The `upload` job: claim the row, stream the stored file to its destination once, settle
 * the row. A blocked owner is a bare return (the row stays `queued`; the
 * recovery sweep sees a finished job and leaves it until the job is gone, then
 * queues it again). The per-upload lock keeps a lease reconcile and a live
 * attempt from meeting.
 */
const processUpload = async (
  data: TemporaryFileDeliveryJobUpload["data"],
  attempt: DeliveryAttempt,
): Promise<void> => {
  await withBlockedOwnerGuard(data.workspaceId, async () => {
    const ran = await runTemporaryFileExclusive(data.uploadId, () =>
      runUpload(data, attempt),
    )
    if (!ran) {
      logger.info(
        { uploadId: data.uploadId },
        "Temporary file delivery job skipped: another worker holds the file",
      )
    }
  })
}

/**
 * Sweeps what a late presigned PUT left under a purged workspace's prefix. Not
 * behind the blocked-owner guard: the workspace is already gone.
 */
const sweepWorkspaceUploads = async (workspaceId: string): Promise<void> => {
  const deleted = await temporaryFileService.sweepWorkspacePrefix(workspaceId)
  if (deleted > 0) {
    logger.info(
      { workspaceId, deleted },
      "Deleted uploads a late PUT left under a purged workspace",
    )
  }
}

/** Dispatches one job of the `temporaryFileDelivery` queue; an unknown type is a no-op. */
export const processTemporaryFileDeliveryJob = async (
  job: Job<TemporaryFileDeliveryJobData>,
): Promise<void> => {
  const { data } = job
  switch (data.type) {
    case TemporaryFileDeliveryJobAction.upload:
      await runJobWithAuditContext(
        {
          workspaceId: data.data.workspaceId,
          source: `temporary-file:${data.type}`,
        },
        () =>
          processUpload(data.data, {
            attemptsMade: job.attemptsMade,
            maxAttempts: job.opts.attempts ?? 1,
          }),
      )
      return
    case TemporaryFileDeliveryJobAction.sweepWorkspaceUploads:
      await sweepWorkspaceUploads(data.data.workspaceId)
      return
    default:
      return
  }
}
