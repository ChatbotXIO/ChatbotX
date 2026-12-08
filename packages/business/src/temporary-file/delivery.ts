import type { TemporaryFileModel } from "@chatbotx.io/database/types"
import { distributedLock, isLockAcquisitionError } from "@chatbotx.io/redis"
import type { TemporaryFileIntake, TemporaryFileScope } from "./destination"
import { findOwnedTemporaryFileWithTarget, rereadTemporaryFile } from "./intake"
import { TEMPORARY_FILE_LOCKS } from "./locks"
import { temporaryFileService } from "./service"

/** The CAS a reconcile ends with: found once is succeeded, an abandoned `processing` is unknown, anything else stays. */
const settleReconciled = async (
  destination: TemporaryFileIntake,
  row: TemporaryFileModel,
  deliveredIds: string[],
): Promise<TemporaryFileModel | null> => {
  const [externalId] = deliveredIds
  if (deliveredIds.length === 1 && externalId !== undefined) {
    return await temporaryFileService.complete(row, externalId)
  }
  if (row.status === "processing") {
    return await temporaryFileService.end(
      row,
      { status: "outcomeUnknown" },
      destination.policy,
    )
  }
  return row
}

/**
 * Settles a file that may have reached the destination, from the ids it holds
 * under the row's name: one is `succeeded` (and `afterDelivered` runs), none ends
 * an abandoned `processing` row as `outcomeUnknown`; storage is cleaned either way.
 */
export const settleDeliveredTemporaryFile = async (
  destination: TemporaryFileIntake,
  row: TemporaryFileModel,
  deliveredIds: string[],
): Promise<TemporaryFileModel | null> => {
  const next = await settleReconciled(destination, row, deliveredIds)
  if (next?.status === "succeeded" && row.status !== "succeeded") {
    await destination.afterDelivered?.(next)
  }
  return next
}

/**
 * Settles a file that may have reached the destination, without ever sending it
 * again: the destination is asked what it holds under the row's name. Exactly one
 * match is `succeeded`; otherwise a `processing` row (an expired lease) becomes
 * `outcomeUnknown`, and an `outcomeUnknown` row stays. The queue's recovery sweep
 * uses this too.
 */
export const reconcileTemporaryFile = async <TTarget>(
  destination: TemporaryFileIntake<TTarget>,
  target: TTarget,
  row: TemporaryFileModel,
): Promise<TemporaryFileModel> => {
  const deliveredIds = row.destinationName
    ? await destination.findDeliveredIds(target, row.destinationName)
    : []
  const next = await settleDeliveredTemporaryFile(
    destination,
    row,
    deliveredIds,
  )
  return next ?? (await rereadTemporaryFile(row))
}

/**
 * The destination returned the file: the row is `succeeded` and its storage is
 * cleaned (`null` when a sweep settled it first), and the destination's
 * `afterDelivered` runs.
 */
export const completeDeliveredTemporaryFile = async (
  destination: TemporaryFileIntake,
  row: TemporaryFileModel,
  externalId: string,
): Promise<TemporaryFileModel | null> => {
  const completed = await temporaryFileService.complete(row, externalId)
  if (completed) {
    await destination.afterDelivered?.(completed)
  }
  return completed
}

/**
 * Runs `fn` as the only worker on one file (the lock renews while `fn` runs).
 * `false` when another worker holds it: the caller skips, the claim and the
 * sweeps stay the source of truth.
 */
export const runTemporaryFileExclusive = async (
  fileId: string,
  fn: () => Promise<void>,
): Promise<boolean> => {
  const lock = TEMPORARY_FILE_LOCKS.file(fileId)
  try {
    await distributedLock.runExclusive({ ...lock, fn })
    return true
  } catch (error) {
    if (isLockAcquisitionError(error, lock.key)) {
      return false
    }
    throw error
  }
}

const isCheckable = (row: TemporaryFileModel): boolean =>
  row.status === "outcomeUnknown" ||
  (row.status === "processing" &&
    row.leaseExpiresAt !== null &&
    row.leaseExpiresAt.getTime() < Date.now())

/**
 * The UI's "Check status": reruns the reconcile for an unknown or abandoned
 * file, as the only worker on it. A file another worker holds is returned as it
 * is.
 */
export const checkTemporaryFile = async <TTarget>(
  destination: TemporaryFileIntake<TTarget>,
  scope: TemporaryFileScope,
  fileId: string,
): Promise<TemporaryFileModel> => {
  const { file, target } = await findOwnedTemporaryFileWithTarget(
    destination,
    scope,
    fileId,
  )
  if (!isCheckable(file)) {
    return file
  }
  let checked = file
  await runTemporaryFileExclusive(file.id, async () => {
    checked = await reconcileTemporaryFile(destination, target, file)
  })
  return checked
}
