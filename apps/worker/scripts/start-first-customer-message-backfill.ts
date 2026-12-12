/**
 * Starts the `Conversation.firstCustomerMessageAt` backfill: queues its first
 * step on the `low` queue; every later step is queued by the previous one
 * (`apps/worker/src/backfill/first-customer-message-at.ts`; why the backfill
 * exists and what it covers: the job JSDoc in
 * `packages/worker-config/src/queues/low/index.ts`).
 *
 * Usage: `pnpm --filter worker backfill:first-customer-message` (no arguments;
 * an unknown flag throws). Start it right after the worker deploy, once the
 * `EXPLAIN` approval of `docs/inbox-filters.md` ("Backfill of
 * `firstCustomerMessageAt`") is done. The run's own start (now) is taken once
 * here and carried in every job; rerunning is a full, safe pass. The job id is
 * `(run start, position)` and is kept for 7 days. Progress is one log line per
 * step.
 */
import { parseArgs } from "node:util"
import {
  enqueueFirstCustomerMessageBackfill,
  firstCustomerMessageBackfillJobId,
} from "@chatbotx.io/worker-config"
import { logger } from "../src/lib/logger"

const main = async (): Promise<void> => {
  // `pnpm run script -- ...` may forward a bare `--`; any other argument throws.
  parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: {},
  })
  const runStart = new Date().toISOString()
  const cursor = { runStart, afterConversationId: null }
  await enqueueFirstCustomerMessageBackfill(cursor)
  logger.info(
    { jobId: firstCustomerMessageBackfillJobId(cursor), runStart },
    "[startFirstCustomerMessageBackfill] first step queued",
  )
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    logger.error({ err }, "[startFirstCustomerMessageBackfill] failed")
    process.exit(1)
  })
