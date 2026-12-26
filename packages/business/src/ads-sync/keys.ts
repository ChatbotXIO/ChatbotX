import { parseEnvBool } from "@chatbotx.io/utils/env"
import { createEnv } from "@t3-oss/env-core"
import { z } from "zod"

/**
 * Emergency kill switch of the ad inventory sync, on by default. Set to false,
 * the scanner enqueues nothing, a queued job does nothing and a manual sync is
 * refused. Which networks a workspace syncs is decided by its credentials
 * (`enabled-networks.ts`), not here.
 */
export const adsSyncEnv = () =>
  createEnv({
    server: {
      ADS_SYNC_ENABLED: z.stringbool().default(true),
      ADS_CHANGE_FEED_ENABLED: z.stringbool().default(true),
    },
    runtimeEnv: process.env,
    skipValidation: process.env.SKIP_ENV_CHECK === "true",
  })

/**
 * With SKIP_ENV_CHECK=true the zod default is skipped: the value is then
 * undefined (unset, so on) or the raw text (`parseEnvBool`).
 */
export const isAdsSyncEnabled = (): boolean => {
  const value: unknown = adsSyncEnv().ADS_SYNC_ENABLED
  return value === undefined || parseEnvBool(value)
}

/**
 * Emergency off switch of the Google `change_status` accelerator, on by
 * default. Off, the scanner queues no poll and a queued one does nothing; the
 * scheduled inventory passes are unaffected.
 */
export const isAdsChangeFeedEnabled = (): boolean => {
  const value: unknown = adsSyncEnv().ADS_CHANGE_FEED_ENABLED
  return value === undefined || parseEnvBool(value)
}
