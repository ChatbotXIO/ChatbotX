/**
 * Backfills, verifies and maintains `ConversationMessageFloor` on every message
 * database (the main DB and each registered shard). NEVER run it without
 * approval; the steps and order are in docs/scaling-messaging.md.
 *
 * Usage (`--shard=<MessageShard id>` limits it to one database):
 *   pnpm --filter @chatbotx.io/database db:conversation-floor -- --mode=backfill [--restart] [--slice-hours=24]
 *   pnpm --filter @chatbotx.io/database db:conversation-floor -- --mode=verify
 *   pnpm --filter @chatbotx.io/database db:conversation-floor -- --mode=clear-marker
 *   pnpm --filter @chatbotx.io/database db:conversation-floor -- --mode=resume-compression   (after a hard kill: resumes the jobs of the recovery key)
 *
 * Exit code is 1 when a backfill was stopped or a verification did not pass.
 */
import { db } from "../../src/client"
import { MessageShardConnectionManager } from "../../src/sharding/message/connection-manager"
import type { StatementTimeout } from "../../src/statement-timeout"
import { backfillConversationFloors } from "./backfill"
import {
  abortOnTermination,
  resumeCompressionUnderLock,
  selectTargets,
} from "./database"
import {
  clearConversationFloorMarker,
  verifyConversationFloors,
} from "./verify"

const FLOOR_MODES = [
  "backfill",
  "verify",
  "clear-marker",
  "resume-compression",
] as const
type FloorMode = (typeof FLOOR_MODES)[number]

interface FloorCliOptions {
  mode: FloorMode
  restart: boolean
  shardId: string | null
  sliceHours: number | null
  statementTimeout: StatementTimeout
}

const DEFAULT_STATEMENT_TIMEOUT_MS = 600_000

const flagValue = (argv: string[], name: string): string | undefined =>
  argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)

const positiveInt = (
  argv: string[],
  name: string,
  fallback: number,
): number => {
  const raw = flagValue(argv, name)
  if (raw === undefined) {
    return fallback
  }
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`--${name} must be a positive integer, got "${raw}"`)
  }
  return value
}

const parseFloorArgs = (argv: string[]): FloorCliOptions => {
  const mode = FLOOR_MODES.find(
    (candidate) => candidate === flagValue(argv, "mode"),
  )
  if (!mode) {
    throw new Error(`--mode must be one of: ${FLOOR_MODES.join(", ")}`)
  }
  return {
    mode,
    restart: argv.includes("--restart"),
    shardId: flagValue(argv, "shard") ?? null,
    sliceHours:
      flagValue(argv, "slice-hours") === undefined
        ? null
        : positiveInt(argv, "slice-hours", 1),
    statementTimeout: `${positiveInt(argv, "statement-timeout-ms", DEFAULT_STATEMENT_TIMEOUT_MS)}ms`,
  }
}

/** Runs the chosen mode on every readable message database (or the one named by `--shard`). */
const main = async (argv: string[]): Promise<boolean> => {
  const options = parseFloorArgs(argv)
  const manager = new MessageShardConnectionManager(db)
  // Backfill and verify stop after the current batch, so the compression jobs are re-enabled.
  const abortSignal =
    options.mode === "backfill" || options.mode === "verify"
      ? abortOnTermination()
      : undefined
  let allPassed = true
  try {
    for (const { shard, client } of await selectTargets(
      manager,
      options.shardId,
    )) {
      if (abortSignal?.aborted) {
        allPassed = false
        break
      }
      const label = `[${shard.name ?? shard.id}]`
      if (options.mode === "backfill") {
        const result = await backfillConversationFloors(client, {
          abortSignal,
          onChunk: (chunk) =>
            console.log(
              `${label} chunk ${chunk.rangeStart.toISOString()} .. ${chunk.rangeEnd.toISOString()} ${chunk.isCompressed ? "(compressed)" : ""}: ${chunk.slices} slices, ${chunk.rows} floors (rows grouped per slice), ${chunk.milliseconds} ms`,
            ),
          onSlice: (slice) =>
            console.log(
              `${label} ${slice.from.toISOString()} .. ${slice.to.toISOString()}: ${slice.rows} floors`,
            ),
          restart: options.restart,
          sliceHours: options.sliceHours,
          statementTimeout: options.statementTimeout,
        })
        console.log(
          `${label} backfill ${result.completed ? "finished" : "stopped (resumable)"}: ${result.slices} slices, ${result.rowsWritten} floors written`,
        )
        allPassed &&= result.completed
      } else if (options.mode === "verify") {
        const result = await verifyConversationFloors(client, {
          abortSignal,
          onChunk: (progress) =>
            console.log(
              `${label} chunk ${progress.chunk}/${progress.of}: missingFloor=${progress.missingFloor} floorTooHigh=${progress.floorTooHigh}, ${progress.milliseconds} ms`,
            ),
          statementTimeout: options.statementTimeout,
        })
        console.log(
          `${label} verify: chunks=${result.chunks} checked=${result.checked} missingFloor=${result.missingFloor} floorTooHigh=${result.floorTooHigh} marker=${result.markerWritten ? "written" : "NOT written"}`,
        )
        if (result.samples.length > 0) {
          console.log(
            `${label} sample (workspace:conversation): ${result.samples.join(" ")}`,
          )
        }
        allPassed &&= result.markerWritten
      } else if (options.mode === "resume-compression") {
        // A recovery command tries every database: one that fails does not
        // leave the jobs of the next ones paused.
        try {
          const resumed = await resumeCompressionUnderLock(client)
          console.log(
            `${label} compression jobs ${resumed.length > 0 ? `resumed: [${resumed.join(", ")}]` : "need no resume (no recovery key)"}`,
          )
        } catch (error) {
          console.error(`${label} compression resume failed:`, error)
          allPassed = false
        }
      } else {
        const existed = await clearConversationFloorMarker(client)
        console.log(`${label} marker ${existed ? "removed" : "was not set"}`)
      }
    }
  } finally {
    await manager.shutdown()
  }
  return allPassed
}

main(process.argv.slice(2))
  .then((passed) => process.exit(passed ? 0 : 1))
  .catch((error) => {
    console.error("Conversation floor script failed:", error)
    process.exit(1)
  })
