import { createEnv } from "@t3-oss/env-core"
import { z } from "zod"

/**
 * Kill switch for the conversation and phone attribution facts: off, the
 * worker enqueues nothing and a job already queued does nothing. Defaults to
 * on, like the contact activity store writers.
 */
export const adsAttributionEnv = () =>
  createEnv({
    server: {
      ADS_ATTRIBUTION_FACTS_ENABLED: z.stringbool().default(true),
    },
    runtimeEnv: process.env,
    skipValidation: process.env.SKIP_ENV_CHECK === "true",
  })

export const isAdsAttributionEnabled = (): boolean =>
  adsAttributionEnv().ADS_ATTRIBUTION_FACTS_ENABLED
