import type { MessageShardDatabaseClient } from "../../src/sharding/message/client"
import type { SqlExecutor } from "../../src/timescale"
import {
  type CompressionPauseOptions,
  type LockedShardClient,
  withCompressionPaused,
  withFloorMaintenanceLock,
} from "../conversation-floor/database"
import { repairContactInboxTimestamps } from "./contact-inbox"
import { deleteDuplicateThreadControlMessages } from "./duplicates"
import {
  readAffectedContactInboxIds,
  repairThreadControlMessages,
} from "./messages"

export interface RepairShardOptions {
  abortSignal?: AbortSignal
  batchSize: number
  /** Delete the 1970 rows that have an exact twin, instead of the repair. */
  deleteDuplicates?: boolean
  dryRun: boolean
  label: string
  pause?: CompressionPauseOptions
  /**
   * The message database IS the main database: the ContactInbox repair then runs
   * on the locked connection (a second connection from a small pool could wait forever).
   */
  sharesMainDatabase?: boolean
}

/**
 * Repairs one message database and the `ContactInbox` rows of its 1970 rows on
 * the main database. A dry run only counts: no lock, no pause. `--apply` runs
 * under the floor maintenance lock (so two maintenance runs never pause and
 * resume over each other) with the compression jobs paused.
 */
export const repairShard = async (
  shard: MessageShardDatabaseClient,
  mainDb: SqlExecutor,
  options: RepairShardOptions,
): Promise<void> => {
  const { abortSignal, batchSize, deleteDuplicates, dryRun, label } = options
  const run = async (messages: LockedShardClient): Promise<void> => {
    // Read before the repair moves the 1970 rows, and repair the contact
    // inboxes of this shard right away: a message repair that fails after a
    // committed batch would otherwise strand them, because the next run no
    // longer finds the rows it moved. The update is guarded and idempotent.
    if (abortSignal?.aborted) {
      throw new Error("Stopped by a signal before the repair started.")
    }
    if (deleteDuplicates) {
      console.log(
        `${label} duplicates ${dryRun ? "(dry run)" : ""}`,
        await deleteDuplicateThreadControlMessages(messages, {
          abortSignal,
          dryRun,
        }),
      )
      return
    }
    const contactInboxIds = await readAffectedContactInboxIds(messages)
    console.log(
      `${label} ContactInbox ${dryRun ? "(dry run)" : ""}`,
      await repairContactInboxTimestamps(
        options.sharesMainDatabase ? messages : mainDb,
        contactInboxIds,
        { abortSignal, dryRun },
      ),
    )
    console.log(
      `${label} messages ${dryRun ? "(dry run)" : ""}`,
      await repairThreadControlMessages(messages, {
        abortSignal,
        batchSize,
        dryRun,
      }),
    )
  }
  if (dryRun) {
    await run(shard)
    return
  }
  await withFloorMaintenanceLock(shard, (locked) =>
    withCompressionPaused(locked, shard, () => run(locked), {
      abortSignal,
      ...options.pause,
    }),
  )
}
