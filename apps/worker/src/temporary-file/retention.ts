import { temporaryFileService } from "@chatbotx.io/business"
import { temporaryFilePurposes } from "@chatbotx.io/database/partials"
import type {
  TemporaryFileIdCursor,
  TemporaryFileSweepCursor,
} from "@chatbotx.io/database/repositories"
import { logger } from "../lib/logger"
import { runSweepExclusive } from "../lib/sweep-exclusive"
import { temporaryFileDestinations } from "./destinations"
import { forEachSweepRow } from "./sweep-pages"

const LOCK_KEY = "schedule:purge-temporary-files"
/** The lock renews while the run works; this only bounds a crashed holder. */
const LOCK_TIMEOUT_SECONDS = 1800

/** The purposes whose files go with their inbox. */
const inboxScopedPurposes = () =>
  temporaryFilePurposes.options.filter(
    (purpose) => temporaryFileDestinations[purpose].ownerScope === "inbox",
  )

/**
 * Daily: gives the finished files of a deleted inbox a deadline (nothing else
 * would ever delete them), deletes the stored object of every finished upload once the late-PUT
 * guard has passed (a second delete catches an object a late PUT recreated), then
 * the rows that are no longer needed: unsuccessful for 30 days, or whose copy
 * at the destination is gone. A row is never deleted before its storage is clean.
 */
export async function purgeTemporaryFiles(): Promise<void> {
  await runSweepExclusive(LOCK_KEY, LOCK_TIMEOUT_SECONDS, async () => {
    const now = new Date()
    const purposes = inboxScopedPurposes()
    await forEachSweepRow<TemporaryFileIdCursor>(
      (page) => temporaryFileService.listOrphaned({ ...page, purposes }),
      (row) =>
        temporaryFileService.markRemoved(
          row,
          temporaryFileDestinations[row.purpose].policy,
        ),
    )
    let cleaned = 0
    await forEachSweepRow<TemporaryFileSweepCursor>(
      (page) =>
        temporaryFileService.listPendingStorageCleanup({ ...page, now }),
      async (row) => {
        if (await temporaryFileService.cleanupStorage(row)) {
          cleaned += 1
        }
      },
    )
    let deleted = 0
    await forEachSweepRow<TemporaryFileSweepCursor>(
      (page) => temporaryFileService.listDeletable({ ...page, now }),
      async (row) => {
        if (await temporaryFileService.deleteCleaned(row.id)) {
          deleted += 1
        }
      },
    )
    if (cleaned + deleted > 0) {
      logger.info(
        { cleaned, deleted },
        "purgeTemporaryFiles: storage cleaned, rows deleted",
      )
    }
  })
}
