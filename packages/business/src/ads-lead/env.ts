import { parseEnvBool } from "@chatbotx.io/utils/env"
import { createEnv } from "@t3-oss/env-core"
import { z } from "zod"

/**
 * Emergency off switches of the lead engine, all off by default (the engine is on):
 * - `ADS_LEADS_BACKFILL_ENABLED=false` stops the workspace backfill;
 * - `ADS_LEADS_DISABLED=true` stops receipt processing, quarantine recovery, events and the
 *   rollout controller; it never stops storing a receipt or erasing a lead;
 * - `ADS_LEADS_ROLLOUT_HOLD=true` keeps the controller from switching receipts on;
 * - `ADS_LEAD_SIGNALS_DISABLED=true` stops new hand-offs of lead status signals to the networks
 *   (signals are still recorded, and what was handed off already keeps going).
 */
export const adsLeadsEnv = () =>
  createEnv({
    server: {
      ADS_LEADS_BACKFILL_ENABLED: z.stringbool().default(true),
      ADS_LEADS_DISABLED: z.stringbool().default(false),
      ADS_LEADS_ROLLOUT_HOLD: z.stringbool().default(false),
      ADS_LEAD_SIGNALS_DISABLED: z.stringbool().default(false),
    },
    runtimeEnv: process.env,
    skipValidation: process.env.SKIP_ENV_CHECK === "true",
  })

/**
 * With SKIP_ENV_CHECK=true the zod default is skipped: the value is then
 * undefined (unset, so the default) or the raw text (`parseEnvBool`).
 */
const readFlag = (value: unknown, fallback: boolean): boolean =>
  value === undefined ? fallback : parseEnvBool(value)

export const isAdsLeadBackfillEnabled = (): boolean =>
  readFlag(adsLeadsEnv().ADS_LEADS_BACKFILL_ENABLED, true)

export const isAdsLeadsDisabled = (): boolean =>
  readFlag(adsLeadsEnv().ADS_LEADS_DISABLED, false)

export const isAdsLeadRolloutHeld = (): boolean =>
  readFlag(adsLeadsEnv().ADS_LEADS_ROLLOUT_HOLD, false)

export const isAdsLeadSignalsDisabled = (): boolean =>
  readFlag(adsLeadsEnv().ADS_LEAD_SIGNALS_DISABLED, false)
