import type { TemporaryFileErrorCode } from "@chatbotx.io/database/partials"
import type { TemporaryFilePatch } from "@chatbotx.io/database/repositories"
import type { TemporaryFileModel } from "@chatbotx.io/database/types"
import type { TemporaryFilePolicy } from "./destination"

/**
 * The compare-and-set patches of every status change, in one place. Each one
 * bumps `revision` and sets the deadlines the sweeps read from the purpose's
 * policy, so a row never changes status without its next due time changing too.
 */

export const versionOf = (row: TemporaryFileModel) => ({
  id: row.id,
  status: row.status,
  revision: row.revision,
})

const afterNow = (ms: number): Date => new Date(Date.now() + ms)

/** What every end state shares: nothing due, no lease, the object due for deletion. */
const endedPatch = (
  row: TemporaryFileModel,
): Omit<TemporaryFilePatch, "status"> => ({
  revision: row.revision + 1,
  leaseExpiresAt: null,
  nextActionAt: null,
  storageCleanupAt: new Date(),
})

/** The upload is verified: the job is due to run, and recovery looks again after the delay. */
export const queuedPatch = (
  row: TemporaryFileModel,
  input: { eTag: string; policy: TemporaryFilePolicy },
): TemporaryFilePatch => ({
  status: "queued",
  revision: row.revision + 1,
  storageETag: input.eTag,
  verifiedAt: new Date(),
  nextActionAt: afterNow(input.policy.recoveryDelayMs),
})

export const claimedPatch = (
  row: TemporaryFileModel,
  policy: TemporaryFilePolicy,
): TemporaryFilePatch => {
  const leaseExpiresAt = afterNow(policy.leaseMs)
  return {
    status: "processing",
    revision: row.revision + 1,
    leaseExpiresAt,
    nextActionAt: leaseExpiresAt,
  }
}

/** Proven not applied: back to `queued` for BullMQ's retry. */
export const requeuedPatch = (
  row: TemporaryFileModel,
  policy: TemporaryFilePolicy,
): TemporaryFilePatch => ({
  status: "queued",
  revision: row.revision + 1,
  leaseExpiresAt: null,
  nextActionAt: afterNow(policy.recoveryDelayMs),
})

/** The destination holds the file. The row is kept for as long as it does. */
export const succeededPatch = (
  row: TemporaryFileModel,
  externalId: string,
): TemporaryFilePatch => ({
  ...endedPatch(row),
  status: "succeeded",
  externalId,
  errorCode: null,
  finishedAt: new Date(),
  deleteAfterAt: null,
})

/** The destination may hold the file; it is never retention-eligible. */
export const outcomeUnknownPatch = (
  row: TemporaryFileModel,
): TemporaryFilePatch => ({
  ...endedPatch(row),
  status: "outcomeUnknown",
})

type TemporaryFileFailed = {
  status: "failed"
  errorCode: TemporaryFileErrorCode
}
type TemporaryFileExpired = { status: "expired" }
type TemporaryFileOutcomeUnknown = { status: "outcomeUnknown" }
/** A definite end without a file. */
export type TemporaryFileDefiniteEnd =
  | TemporaryFileFailed
  | TemporaryFileExpired
/** Every way a row ends without a file at the destination. */
export type TemporaryFileEndOutcome =
  | TemporaryFileDefiniteEnd
  | TemporaryFileOutcomeUnknown

/** A definite end without a file: `failed` with a code, or `expired` for an upload never finished. */
export const failedPatch = (
  row: TemporaryFileModel,
  input: TemporaryFileDefiniteEnd,
  policy: TemporaryFilePolicy,
): TemporaryFilePatch => ({
  ...endedPatch(row),
  status: input.status,
  errorCode: input.status === "failed" ? input.errorCode : null,
  finishedAt: new Date(),
  deleteAfterAt: afterNow(policy.failureRetentionMs),
})
