import {
  pendingAdClickService,
  withBlockedOwnerGuard,
} from "@chatbotx.io/business"
import { toLoggableDatabaseError } from "@chatbotx.io/database/client"
import type {
  DuePendingAdClick,
  PendingAdClickCursor,
} from "@chatbotx.io/database/repositories"
import { distributedLock, distributedStore } from "@chatbotx.io/redis"
import { logger } from "../../lib/logger"

const LOCK_TTL_SECONDS = 55
const BATCH_SIZE = 100
/** A backlog larger than this waits for the next minute. */
const MAX_BATCHES_PER_RUN = 20
const EXPIRE_BATCH_SIZE = 1000
const MAX_EXPIRE_BATCHES_PER_RUN = 20
/** Where the last run stopped. */
const CURSOR_KEY = "schedule:repair-pending-ad-clicks:cursor"
const CURSOR_TTL_SECONDS = 3 * 60 * 60

const groupByWorkspace = (rows: readonly DuePendingAdClick[]) => {
  const groups = new Map<string, DuePendingAdClick[]>()
  for (const row of rows) {
    groups.set(row.workspaceId, [...(groups.get(row.workspaceId) ?? []), row])
  }
  return groups
}

/** Deletes the rows past their expiry, a bounded number per run. */
const expireStaleRows = async (now: Date): Promise<number> => {
  let expired = 0
  for (let batch = 0; batch < MAX_EXPIRE_BATCHES_PER_RUN; batch++) {
    const deleted = await pendingAdClickService.expire({
      limit: EXPIRE_BATCH_SIZE,
      now,
    })
    expired += deleted
    if (deleted < EXPIRE_BATCH_SIZE) {
      break
    }
  }
  return expired
}

/**
 * Every minute: logs the ad touch of each click that was remembered before its
 * message was saved but never logged (the worker stopped in between), then
 * deletes the rows past their expiry (whatever became of them). Repair runs
 * first so a stalled schedule never deletes a row it has not tried. Walks the due
 * rows by creation time and id. Idempotent: the touch carries the stored message's own key, so a
 * click already logged is never added twice, and a failed row is retried on
 * the next run until it expires. The blocked-owner check runs once per
 * workspace per run; a blocked owner's rows are skipped and expire. The keyset
 * position is kept in Redis between runs, so a backlog larger than one run's
 * budget is worked through over several runs.
 */
export async function repairPendingAdClicks() {
  return await distributedLock.runExclusive({
    key: "schedule:repair-pending-ad-clicks",
    timeoutInSeconds: LOCK_TTL_SECONDS,
    fn: async () => {
      const now = new Date()

      const isActive = new Map<string, boolean>()
      const isWorkspaceActive = async (workspaceId: string) => {
        const known = isActive.get(workspaceId)
        if (known !== undefined) {
          return known
        }
        const active =
          (await withBlockedOwnerGuard(workspaceId, async () => true)) === true
        isActive.set(workspaceId, active)
        return active
      }

      let recorded = 0
      let after = await distributedStore.get<PendingAdClickCursor>(CURSOR_KEY)
      let reachedEnd = false
      for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
        const rows = await pendingAdClickService.listDue({
          after,
          limit: BATCH_SIZE,
          now,
        })
        for (const [workspaceId, workspaceRows] of groupByWorkspace(rows)) {
          try {
            if (await isWorkspaceActive(workspaceId)) {
              recorded += await pendingAdClickService.repair(
                workspaceId,
                workspaceRows,
              )
            }
          } catch (error) {
            logger.warn(
              {
                err: toLoggableDatabaseError(error),
                workspaceId,
                rows: workspaceRows.length,
              },
              "Could not repair the pending ad clicks of a workspace",
            )
          }
        }
        after = rows.at(-1) ?? after
        if (rows.length < BATCH_SIZE) {
          reachedEnd = true
          break
        }
      }
      // A backlog of rows that cannot be repaired must not hide the newer ones:
      // the next run continues where this one stopped, and starts over at the end.
      if (reachedEnd || !after) {
        await distributedStore.delete(CURSOR_KEY)
      } else {
        const { createdAtExact, id } = after
        await distributedStore.put(
          CURSOR_KEY,
          { createdAtExact, id },
          CURSOR_TTL_SECONDS,
        )
      }
      const expired = await expireStaleRows(now)
      if (recorded > 0 || expired > 0) {
        logger.info({ recorded, expired }, "Repaired pending ad clicks")
      }
      return { recorded, expired }
    },
  })
}
