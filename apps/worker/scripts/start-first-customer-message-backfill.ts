/**
 * Starts the `Conversation.firstCustomerMessageAt` backfill: queues its first
 * batch on the `low` queue; every later batch is queued by the previous one
 * (`apps/worker/src/backfill/first-customer-message-at.ts`).
 *
 * Usage:
 *   pnpm --filter worker backfill:first-customer-message -- --cutoff <iso>
 *
 * `--cutoff` is an ISO timestamp at or after the full-fleet deploy of the live
 * writers: conversations created before it are walked, later ones belong to
 * the writers alone. It is carried unchanged by every batch and is part of the
 * job id, so a run with another cutoff is a new run. Run the `EXPLAIN` approval
 * of `docs/inbox-filters.md` ("Backfill of `firstCustomerMessageAt`") first.
 * Idempotent: repeating the same command while the first batch is still stored
 * (kept 7 days) is a no-op. To cover workspaces skipped as frozen, start a new
 * run with a later `--cutoff`.
 */
import { parseArgs } from "node:util"
import {
  enqueueFirstCustomerMessageBackfill,
  firstCustomerMessageBackfillJobId,
} from "@chatbotx.io/worker-config"
import { logger } from "../src/lib/logger"

const main = async (): Promise<void> => {
  // `pnpm run script -- --flag` may forward the bare `--`; drop it.
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: { cutoff: { type: "string" } },
  })
  if (!values.cutoff) {
    throw new Error("--cutoff <iso timestamp> is required")
  }
  const cursor = { cutoff: values.cutoff, afterConversationId: null }
  await enqueueFirstCustomerMessageBackfill(cursor)
  logger.info(
    { jobId: firstCustomerMessageBackfillJobId(cursor), cutoff: values.cutoff },
    "[startFirstCustomerMessageBackfill] first batch queued",
  )
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    logger.error({ err }, "[startFirstCustomerMessageBackfill] failed")
    process.exit(1)
  })
