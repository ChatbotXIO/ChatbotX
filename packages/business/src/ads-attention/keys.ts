import { parseEnvBool } from "@chatbotx.io/utils/env"
import { createEnv } from "@t3-oss/env-core"
import { z } from "zod"

/**
 * Emergency off switch of "Needs attention", on by default and nothing to
 * configure: set `ADS_ATTENTION_ENABLED=false` only to stop it during an
 * incident. Off, the writers record no attention, the health scanner checks
 * nothing and no change is drained (the inventory run, account deletion and
 * the scanner leave them queued); retention keeps running.
 */
const adsAttentionEnv = () =>
  createEnv({
    server: {
      ADS_ATTENTION_ENABLED: z.stringbool().default(true),
      ADS_ATTENTION_WEBHOOKS_ENABLED: z.stringbool().default(true),
    },
    runtimeEnv: process.env,
    skipValidation: process.env.SKIP_ENV_CHECK === "true",
  })

/**
 * With SKIP_ENV_CHECK=true the zod default is skipped: the value is then
 * undefined (unset, so on) or the raw text (`parseEnvBool`).
 */
export const isAdsAttentionEnabled = (): boolean => {
  const value: unknown = adsAttentionEnv().ADS_ATTENTION_ENABLED
  return value === undefined || parseEnvBool(value)
}

/**
 * Emergency pause of the attention webhooks, on by default and independent
 * of `ADS_ATTENTION_ENABLED`: set `ADS_ATTENTION_WEBHOOKS_ENABLED=false` to
 * stop handing attention transitions to webhooks during an incident. Paused,
 * the outbox, summary windows and members are kept and nothing is claimed;
 * deliveries already recorded keep their normal delivery and expiry.
 */
export const isAdsAttentionWebhooksEnabled = (): boolean => {
  const value: unknown = adsAttentionEnv().ADS_ATTENTION_WEBHOOKS_ENABLED
  return value === undefined || parseEnvBool(value)
}
