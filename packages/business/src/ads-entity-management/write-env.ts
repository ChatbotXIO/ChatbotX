import { parseEnvBool } from "@chatbotx.io/utils/env"
import { createEnv } from "@t3-oss/env-core"
import { z } from "zod"

/**
 * Emergency off switch of every ad write (`ads.updateEntityStatus` and the
 * writes that follow it). Writes are ON unless it is set; reads, reports and
 * the sync are not touched.
 */
export const adsWritesEnv = () =>
  createEnv({
    server: {
      ADS_WRITES_DISABLED: z.stringbool().default(false),
    },
    runtimeEnv: process.env,
    skipValidation: process.env.SKIP_ENV_CHECK === "true",
  })

/**
 * With SKIP_ENV_CHECK=true the zod default is skipped: the value is then
 * undefined (unset, so writes are on) or the raw text (`parseEnvBool`).
 */
export const isAdsWritesDisabled = (): boolean => {
  const value: unknown = adsWritesEnv().ADS_WRITES_DISABLED
  return value !== undefined && parseEnvBool(value)
}
