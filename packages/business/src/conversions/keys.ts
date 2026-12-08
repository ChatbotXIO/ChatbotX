import { createEnv } from "@t3-oss/env-core"
import { z } from "zod"

/**
 * Where the rollout of the history readers stands, one operator switch:
 *
 * - `verify` (default): the Auto send funnel and delivery summary read from the
 *   Conversions history, and a sampled share of requests also runs the old
 *   working-table read in the background and logs a warning with counts when the
 *   two differ. The working-table prune stays off, because the old read needs the
 *   rows the prune deletes.
 * - `confirmed`: set by an operator once the production mismatch logs have stayed
 *   clean. The comparison stops and the working-table prune may run, store by
 *   store, once that store's history backfill is done.
 */
export const conversionsEnv = () =>
  createEnv({
    server: {
      CONVERSION_READER_PARITY: z
        .enum(["verify", "confirmed"])
        .default("verify"),
    },
    runtimeEnv: process.env,
    skipValidation: process.env.SKIP_ENV_CHECK === "true",
  })
