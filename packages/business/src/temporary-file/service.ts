import type { TemporaryFilePurpose } from "@chatbotx.io/database/partials"
import {
  type TemporaryFileIdCursor,
  type TemporaryFileSweepPage,
  type TemporaryFileSweepResult,
  temporaryFileRepository,
} from "@chatbotx.io/database/repositories"
import type { TemporaryFileModel } from "@chatbotx.io/database/types"
import { uploader } from "@chatbotx.io/filesystem"
import { enqueueWorkspaceUploadSweep } from "@chatbotx.io/worker-config"
import { BaseService } from "../base.service"
import { logger } from "../logger"
import { drainStoredObjects } from "../workspace-lifecycle/purge-batch"
import type { TemporaryFilePolicy } from "./destination"
import { temporaryFileWorkspacePrefix } from "./storage-path"
import {
  claimedPatch,
  failedPatch,
  outcomeUnknownPatch,
  requeuedPatch,
  succeededPatch,
  type TemporaryFileEndOutcome,
  versionOf,
} from "./transitions"

const HOUR_MS = 60 * 60 * 1000

/** A storage delete that failed is tried again after this long. */
const STORAGE_RETRY_DELAY_MS = HOUR_MS

/** Objects one page of the late-PUT sweep lists and deletes. */
const PREFIX_SWEEP_PAGE_SIZE = 1000
/** Pages one sweep run reads; a late PUT leaves at most a handful of objects, so a longer listing is an anomaly. */
const PREFIX_SWEEP_MAX_PAGES = 10

/** A sweep page read at one cutoff, fixed for the whole run. */
type TemporaryFileSweepPageInput = TemporaryFileSweepPage & { now: Date }

type UploadJobScope = {
  workspaceId: string
  /** Null for a workspace-scoped purpose. */
  inboxId: string | null
  uploadId: string
}

class TemporaryFileService extends BaseService {
  /**
   * Deletes a workspace's temporary files: each stored object first,
   * then its row (see `drainStoredObjects`). The final workspace cascade drops
   * the rows but never the objects, so without this a staged document would
   * outlive the workspace.
   *
   * A presigned PUT that lands after this pass recreates its object. Once the
   * pass is complete, a delayed sweep of the workspace's prefix (see
   * `sweepWorkspacePrefix`) deletes it after the last signature has expired; the
   * bucket lifecycle rule is the backstop.
   */
  async purgeWorkspace(input: {
    batchSize?: number
    deadlineAt?: number
    maxBatches?: number
    workspaceId: string
  }): Promise<{ complete: boolean; deleted: number }> {
    const result = await drainStoredObjects({
      ...input,
      deleteObject: (path) => uploader.deleteObject(path),
      deleteRow: (id, tx) => temporaryFileRepository.deleteById(id, tx),
      listBatch: (limit, tx) =>
        temporaryFileRepository.listWorkspaceBatch(
          { limit, workspaceId: input.workspaceId },
          tx,
        ),
      logLabel: "temporaryFile.purgeWorkspace",
      objectPath: (row) => row.storagePath,
      table: "TemporaryFile",
    })
    if (result.complete) {
      // A failed enqueue fails the purge pass, which the purge job retries.
      await enqueueWorkspaceUploadSweep(input.workspaceId)
    }
    return result
  }

  /**
   * Deletes everything under a purged workspace's upload prefix: the objects a
   * late presigned PUT recreated. Bounded to a few pages; a longer listing
   * throws so the job retries (what is left shrinks as it is deleted).
   */
  async sweepWorkspacePrefix(workspaceId: string): Promise<number> {
    const prefix = temporaryFileWorkspacePrefix(workspaceId)
    let deleted = 0
    for (let page = 0; page < PREFIX_SWEEP_MAX_PAGES; page += 1) {
      // Not continued by token: what is deleted drops out of the next listing.
      const listing = await uploader.listObjects(prefix, {
        MaxKeys: PREFIX_SWEEP_PAGE_SIZE,
      })
      const keys = (listing.Contents ?? []).flatMap((object) =>
        object.Key ? [object.Key] : [],
      )
      for (const key of keys) {
        await uploader.deleteObject(key)
      }
      deleted += keys.length
      if (!listing.IsTruncated) {
        return deleted
      }
    }
    throw new Error(
      `Upload prefix sweep of workspace ${workspaceId} has more than ${PREFIX_SWEEP_MAX_PAGES * PREFIX_SWEEP_PAGE_SIZE} objects left`,
    )
  }

  /** The row a job names, scoped to its workspace and inbox; a mismatch is `null`. */
  async findForJob(scope: UploadJobScope): Promise<TemporaryFileModel | null> {
    return await temporaryFileRepository.findById({
      id: scope.uploadId,
      workspaceId: scope.workspaceId,
      inboxId: scope.inboxId ?? undefined,
    })
  }

  /** `queued` → `processing` with the policy's lease; `null` when another claim or sweep won. */
  async claim(
    row: TemporaryFileModel,
    policy: TemporaryFilePolicy,
  ): Promise<TemporaryFileModel | null> {
    return await temporaryFileRepository.transition({
      from: { ...versionOf(row), status: "queued" },
      patch: claimedPatch(row, policy),
    })
  }

  /** Proven not applied at the destination: `processing` → `queued` so BullMQ's retry can claim again. */
  async requeue(
    row: TemporaryFileModel,
    policy: TemporaryFilePolicy,
  ): Promise<TemporaryFileModel | null> {
    return await temporaryFileRepository.transition({
      from: { ...versionOf(row), status: "processing" },
      patch: requeuedPatch(row, policy),
    })
  }

  /**
   * Storage cleanup after a transition that already won. A failure here (a database
   * write) is logged, not thrown: the row is settled, and the sweep retries the
   * cleanup from `storageCleanupAt`, which the transition set.
   */
  private async cleanupAfterTransition(row: TemporaryFileModel): Promise<void> {
    try {
      await this.cleanupStorage(row)
    } catch (err) {
      logger.warn(
        { err, uploadId: row.id },
        "Could not clean a temporary file's storage after settling it; the sweep retries",
      )
    }
  }

  /**
   * The destination holds the file: the row is `succeeded` (from `processing`, or
   * from `outcomeUnknown` once the destination is seen to hold it) and its
   * storage is cleaned. `null` when the row moved on first, or is in any other status.
   */
  async complete(
    row: TemporaryFileModel,
    externalId: string,
  ): Promise<TemporaryFileModel | null> {
    if (row.status !== "processing" && row.status !== "outcomeUnknown") {
      return null
    }
    const completed = await temporaryFileRepository.transition({
      from: versionOf(row),
      patch: succeededPatch(row, externalId),
    })
    if (completed) {
      await this.cleanupAfterTransition(completed)
    }
    return completed
  }

  /**
   * The one way to end a row without a file at the destination: `failed` with a
   * code, `expired` (an upload never finished) or `outcomeUnknown` (it may be
   * there; never retention-eligible). Compare-and-set from the row's own version,
   * then its storage is cleaned. `null` when the row moved on first (nothing is
   * cleaned: the winner owns it).
   */
  async end(
    row: TemporaryFileModel,
    outcome: TemporaryFileEndOutcome,
    policy: TemporaryFilePolicy,
  ): Promise<TemporaryFileModel | null> {
    const ended = await temporaryFileRepository.transition({
      from: versionOf(row),
      patch:
        outcome.status === "outcomeUnknown"
          ? outcomeUnknownPatch(row)
          : failedPatch(row, outcome, policy),
    })
    if (ended) {
      await this.cleanupAfterTransition(ended)
    }
    return ended
  }

  /**
   * Recovery re-enqueue of a job that never ran: bumps the generation (part of
   * the job id) at the row's exact version; `null` when another pass or a retry
   * moved the row, so only one caller enqueues.
   */
  async bumpEnqueueGeneration(
    row: TemporaryFileModel,
    policy: TemporaryFilePolicy,
  ): Promise<TemporaryFileModel | null> {
    return await temporaryFileRepository.bumpEnqueueGeneration({
      from: { ...versionOf(row), enqueueGeneration: row.enqueueGeneration },
      nextActionAt: new Date(Date.now() + policy.recoveryDelayMs),
    })
  }

  /**
   * Deletes the row's object. `storageDeletedAt` is set only when the delete
   * started after `storageFinalizeAfter` (the presigned PUT's expiry plus the
   * late-PUT guard): an earlier delete schedules the next one for that moment,
   * which catches an object a late PUT recreated. A failed delete is logged and
   * tried again later. `true` when the object is known gone for good.
   */
  async cleanupStorage(row: TemporaryFileModel): Promise<boolean> {
    if (row.storageDeletedAt) {
      return true
    }
    const startedAt = Date.now()
    try {
      await uploader.deleteObject(row.storagePath)
    } catch (err) {
      logger.warn(
        { err, uploadId: row.id },
        "Could not delete a temporary file's object; the sweep retries",
      )
      await temporaryFileRepository.scheduleStorageCleanup({
        id: row.id,
        at: new Date(startedAt + STORAGE_RETRY_DELAY_MS),
      })
      return false
    }
    if (startedAt < row.storageFinalizeAfter.getTime()) {
      await temporaryFileRepository.scheduleStorageCleanup({
        id: row.id,
        at: row.storageFinalizeAfter,
      })
      return false
    }
    await temporaryFileRepository.markStorageDeleted({
      id: row.id,
      deletedAt: new Date(),
    })
    return true
  }

  /**
   * The destination no longer holds the file (or the owner cleared a failed
   * one): the row goes once its storage is clean and the policy's removal
   * retention has passed.
   */
  async markRemoved(
    row: Pick<TemporaryFileModel, "id" | "workspaceId">,
    policy: TemporaryFilePolicy,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    await temporaryFileRepository.markRemoved({
      id: row.id,
      workspaceId: row.workspaceId,
      deleteAfterAt: new Date(Date.now() + policy.removedRetentionMs),
      metadata,
    })
  }

  /** Unfinished rows whose next action (expiry, recovery, lease reconcile) is due at `page.now`. */
  async listDue(
    page: TemporaryFileSweepPageInput,
  ): Promise<TemporaryFileSweepResult> {
    return await temporaryFileRepository.listDue(page)
  }

  /** Rows whose object is not yet known gone and whose next delete is due at `page.now`. */
  async listPendingStorageCleanup(
    page: TemporaryFileSweepPageInput,
  ): Promise<TemporaryFileSweepResult> {
    return await temporaryFileRepository.listPendingStorageCleanup(page)
  }

  /** Rows with clean storage whose retention has passed at `page.now`. */
  async listDeletable(
    page: TemporaryFileSweepPageInput,
  ): Promise<TemporaryFileSweepResult> {
    return await temporaryFileRepository.listDeletable(page)
  }

  /** Finished rows of these inbox-scoped purposes whose inbox is gone and that have no deadline. */
  async listOrphaned(
    page: TemporaryFileSweepPage<TemporaryFileIdCursor> & {
      purposes: TemporaryFilePurpose[]
    },
  ): Promise<TemporaryFileSweepResult<TemporaryFileIdCursor>> {
    return await temporaryFileRepository.listOrphaned(page)
  }

  /**
   * A sweep that leaves a row alone moves its next action one recovery delay on,
   * so it stops heading every run. Not a transition: the row's version stays, so
   * a job that read it can still claim it.
   */
  async postpone(
    row: TemporaryFileModel,
    policy: TemporaryFilePolicy,
  ): Promise<boolean> {
    return await temporaryFileRepository.postponeNextAction({
      from: versionOf(row),
      nextActionAt: new Date(Date.now() + policy.recoveryDelayMs),
    })
  }

  /** Deletes the row; `false` when its storage is not clean (the row stays). */
  async deleteCleaned(id: string): Promise<boolean> {
    return await temporaryFileRepository.deleteStorageCleaned(id)
  }
}

export const temporaryFileService = new TemporaryFileService()
