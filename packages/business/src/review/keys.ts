import { createEnv } from "@t3-oss/env-core"
import { z } from "zod"

/**
 * The review ingestion switch. `REVIEW_INGESTION_ENABLED` is the kill switch
 * (default off); `REVIEW_INGESTION_WORKSPACE_IDS` is the canary allowlist (a
 * comma list; empty admits every workspace once the switch is on). Read only
 * through `reviewService.isAdmitted`, at execution time in the worker.
 */
export const reviewEnv = () =>
  createEnv({
    server: {
      REVIEW_INGESTION_ENABLED: z.stringbool().default(false),
      REVIEW_INGESTION_WORKSPACE_IDS: z.string().default(""),
    },
    runtimeEnv: process.env,
    skipValidation: process.env.SKIP_ENV_CHECK === "true",
  })
