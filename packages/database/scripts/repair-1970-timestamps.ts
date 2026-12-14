/**
 * Repairs the Messenger thread-control rows dated January 1970 (plan 3.6):
 * the activity/context messages on every message database (copy to the
 * corrected time, delete the 1970 row) and `ContactInbox.threadControlUpdatedAt` /
 * `firstInteractionAt` on the main DB (only the contact inboxes of the 1970 rows). Dry run by default; NEVER run it without
 * approval.
 *
 *   pnpm --filter @chatbotx.io/database db:repair-1970-timestamps            (dry run, counts only)
 *   pnpm --filter @chatbotx.io/database db:repair-1970-timestamps -- --apply
 *   (--batch-size=<n> default 200; --shard=<id> limits the message repair to one database)
 *
 * `--delete-duplicates` (instead of the repair; dry run by default, `--apply` deletes) removes the
 * 1970 rows that have an exact twin at the corrected time. Floors are left alone (still at 1970:
 * too low is safe), so the marker stays and nothing else needs to run.
 * See docs/scaling-messaging.md "1970 repair".
 *
 * Ctrl-C / SIGTERM stop it after the current batch. Run it BEFORE the floor backfill. It leaves the floors alone: a floor that is
 * too low (the 1970 time) only makes a read slower, it never hides a message,
 * and the backfill and verification that follow settle it.
 */
import { db } from "../src/client"
import { MessageShardConnectionManager } from "../src/sharding/message/connection-manager"
import {
  abortOnTermination,
  selectTargets,
} from "./conversation-floor/database"
import { repairShard } from "./repair-1970-timestamps/shard"

const flag = (name: string): string | undefined =>
  process.argv
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.slice(name.length + 3)

const main = async (): Promise<void> => {
  const dryRun = !process.argv.includes("--apply")
  const batchSize = Number(flag("batch-size") ?? 200)
  if (!Number.isInteger(batchSize) || batchSize <= 0) {
    throw new Error("--batch-size must be a positive integer")
  }
  console.log(
    "Reminder: the Messenger timestamp writer fix must be deployed BEFORE this repair, or new 1970 rows keep appearing.",
  )
  const abortSignal = dryRun ? undefined : abortOnTermination()
  const manager = new MessageShardConnectionManager(db)
  try {
    for (const { shard, client } of await selectTargets(
      manager,
      flag("shard") ?? null,
    )) {
      if (abortSignal?.aborted) {
        throw new Error("Stopped by a signal before the next database.")
      }
      await repairShard(client, db, {
        abortSignal,
        batchSize,
        deleteDuplicates: process.argv.includes("--delete-duplicates"),
        dryRun,
        sharesMainDatabase: client === (db as unknown as typeof client),
        label: `[${shard.name ?? shard.id}]`,
      })
    }
  } finally {
    await manager.shutdown()
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("1970 repair failed:", error)
    process.exit(1)
  })
