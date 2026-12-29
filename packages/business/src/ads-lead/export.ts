import { db } from "@chatbotx.io/database/client"
import {
  type AdsLeadExportRow,
  type AdsLeadListFilters,
  adsLeadExportRepository,
} from "@chatbotx.io/database/repositories/ads-lead"
import { uploader } from "@chatbotx.io/filesystem"
import { logger } from "../logger"
import { drainStoredObjects } from "../workspace-lifecycle/purge-batch"
import { assertLeadCapability, ensureLeadFeaturesFloor } from "./capability"
import { adsLeadException } from "./errors"
import { assertLeadsBackfilled } from "./leads"

/** How long a finished file may be fetched. */
export const LEAD_EXPORT_TTL_HOURS = 24
/**
 * How long a download link lives. An erasure invalidates the export at once (no new link is
 * issued) and the file is deleted by the next cleanup; a link issued before the erasure keeps
 * working for at most this long.
 */
export const LEAD_EXPORT_LINK_SECONDS = 60
const CLEANUP_BATCH_SIZE = 50

/** The filter as stored with the export: dates as ISO text. It never holds search text, names, phones or emails. */
export const serializeLeadFilters = (
  filters: AdsLeadListFilters,
): Record<string, unknown> => ({
  ...filters,
  submittedFrom: filters.submittedFrom?.toISOString(),
  submittedTo: filters.submittedTo?.toISOString(),
})

export const parseLeadFilters = (
  stored: Record<string, unknown>,
): AdsLeadListFilters => {
  const { submittedFrom, submittedTo, ...rest } =
    stored as AdsLeadListFilters & {
      submittedFrom?: string
      submittedTo?: string
    }
  return {
    ...rest,
    ...(submittedFrom ? { submittedFrom: new Date(submittedFrom) } : {}),
    ...(submittedTo ? { submittedTo: new Date(submittedTo) } : {}),
  }
}

/** The status the seller sees: a ready file past its expiry or an invalidated export is not ready. */
const effectiveStatus = (row: AdsLeadExportRow): AdsLeadExportRow["status"] => {
  if (
    row.invalidatedAt &&
    ["queued", "running", "ready"].includes(row.status)
  ) {
    return "invalidated"
  }
  if (row.status === "ready" && row.expiresAt && row.expiresAt < new Date()) {
    return "expired"
  }
  return row.status
}

const toExport = (row: AdsLeadExportRow) => ({
  exportId: row.id,
  status: effectiveStatus(row),
  rowCount: row.rowCount,
  expiresAt: row.expiresAt,
  createdAt: row.createdAt,
  failureReason: row.failureReason,
})

export const adsLeadExportService = {
  /** Queues an export of the filter. The file is written by the worker, never in the request. */
  async create(input: {
    workspaceId: string
    actorUserId: string | null
    filters: AdsLeadListFilters
  }) {
    await assertLeadsBackfilled()
    await ensureLeadFeaturesFloor()
    const row = await db.transaction((tx) =>
      adsLeadExportRepository.create(
        {
          workspaceId: input.workspaceId,
          requestedByUserId: input.actorUserId,
          filterShape: serializeLeadFilters(input.filters),
        },
        tx,
      ),
    )
    // The audit line: who, which shape of filter, when; no personal data.
    logger.info(
      {
        workspaceId: input.workspaceId,
        exportId: row.id,
        actorUserId: input.actorUserId,
        filterKeys: Object.keys(row.filterShape ?? {}),
      },
      "ads lead export requested",
    )
    return toExport(row)
  },

  async get(input: { workspaceId: string; exportId: string }) {
    const row = await adsLeadExportRepository.findOne(input)
    if (!row) {
      throw adsLeadException("exportNotFound")
    }
    return toExport(row)
  },

  /** A short-lived private link, only for a file that is ready, not expired and not invalidated. */
  async download(input: { workspaceId: string; exportId: string }) {
    const row = await adsLeadExportRepository.findOne(input)
    if (!row) {
      throw adsLeadException("exportNotFound")
    }
    if (effectiveStatus(row) !== "ready" || !row.storageKey) {
      throw adsLeadException("exportNotReady")
    }
    return {
      exportId: row.id,
      url: await uploader.getPresignedDownload(
        row.storageKey,
        LEAD_EXPORT_LINK_SECONDS,
      ),
      expiresInSeconds: LEAD_EXPORT_LINK_SECONDS,
    }
  },

  /**
   * Mandatory maintenance (runs in every mode): deletes the stored object of every export that
   * expired, was invalidated or failed, found by the key recorded on its row, then drops the key.
   * A failed delete keeps the row for the next run.
   */
  async cleanup(): Promise<{ deleted: number }> {
    await db.transaction((tx) => assertLeadCapability(tx, "maintenance"))
    await adsLeadExportRepository.endInvalidatedQueued()
    let deleted = 0
    for (;;) {
      const batch =
        await adsLeadExportRepository.listCleanup(CLEANUP_BATCH_SIZE)
      let progressed = false
      for (const row of batch) {
        try {
          await uploader.deleteObject(row.storageKey)
        } catch (err) {
          logger.warn(
            { err, exportId: row.id },
            "ads lead export object could not be deleted, retrying later",
          )
          continue
        }
        await adsLeadExportRepository.finishCleanup(row)
        deleted++
        progressed = true
      }
      if (batch.length < CLEANUP_BATCH_SIZE || !progressed) {
        return { deleted }
      }
    }
  },

  /** The workspace purge: stored files first, then their rows (the final cascade never deletes objects). */
  async purgeWorkspace(input: {
    batchSize?: number
    deadlineAt?: number
    maxBatches?: number
    workspaceId: string
  }): Promise<{ complete: boolean; deleted: number }> {
    // Outstanding attempts stop (heartbeat refused, publish refused) before the objects go.
    await db.transaction((tx) =>
      adsLeadExportRepository.invalidateForErasure(
        { workspaceId: input.workspaceId, since: null },
        tx,
      ),
    )
    return await drainStoredObjects({
      ...input,
      deleteObject: (path) => uploader.deleteObject(path),
      deleteRow: (id, tx) => adsLeadExportRepository.deleteById(id, tx),
      listBatch: (limit, tx) =>
        adsLeadExportRepository.listWorkspaceObjects(
          { limit, workspaceId: input.workspaceId },
          tx,
        ),
      logLabel: "adsLeadExport.purgeWorkspace",
      objectPath: (row) => row.storageKey,
      table: "AdsLeadExport",
    })
  },
}
