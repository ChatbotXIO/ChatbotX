import { pgEnum, text, timestamp } from "drizzle-orm/pg-core"
import { z } from "zod"
import { bigintAsString, timestampConfig } from "./shared"

/**
 * Stable, sanitized failure codes of the Conversions API setup (connect and
 * test event). Never a raw exception, callback parameter, token or PII.
 * `connect*` reasons mirror the OAuth callback's `capiReason` values.
 */
export const metaCapiSetupFailureCodes = z.enum([
  "cancelled",
  "notFound",
  "pageNotFound",
  "accountNotFound",
  "datasetFailed",
  "sessionExpired",
  "failed",
  "noScope",
  "tokenInvalid",
  "testFailed",
])
export type MetaCapiSetupFailureCode = z.infer<typeof metaCapiSetupFailureCodes>

export const metaCapiSetupFailureCode = pgEnum(
  "metaCapiSetupFailureCode",
  metaCapiSetupFailureCodes.enum,
)

/**
 * How a destination's dedicated token was obtained: a Facebook login (the
 * Conversions OAuth or the WhatsApp Embedded Signup popup) or a dataset id and
 * access token pasted by the member / sent by an API caller. `null` on rows
 * connected before the column existed and on destinations without a dedicated token.
 */
export const metaCapiConnectionMethods = z.enum([
  "facebookLogin",
  "customDataset",
])
export type MetaCapiConnectionMethod = z.infer<typeof metaCapiConnectionMethods>

export const metaCapiConnectionMethod = pgEnum(
  "metaCapiConnectionMethod",
  metaCapiConnectionMethods.enum,
)

/**
 * Who changed the Conversions API settings of a channel integration, and how
 * the last connect / test attempts ended. Spread into
 * `IntegrationMessenger`, `IntegrationInstagram` and `IntegrationWhatsapp`, so
 * the three tables cannot drift. Each table declares the
 * `capiSettingsUpdatedById` FK (`User`, SET NULL) and its partial index itself.
 *
 * `capiBusinessId` is NOT here: WhatsApp already stores `businessId`.
 */
export const metaCapiSetupAuditColumns = {
  capiSettingsUpdatedById: bigintAsString(),
  capiSettingsUpdatedAt: timestamp(timestampConfig),
  capiLastTestedAt: timestamp(timestampConfig),
  capiLastTestSucceededAt: timestamp(timestampConfig),
  capiLastTestFailureCode: metaCapiSetupFailureCode(),
  capiLastConnectFailedAt: timestamp(timestampConfig),
  capiLastConnectFailureCode: metaCapiSetupFailureCode(),
  capiConnectionMethod: metaCapiConnectionMethod(),
  /**
   * Newest production event delivered to this destination (Meta CAPI or Ads
   * auto-send). Advanced at most once a minute per destination by the terminal
   * transition and by the history backfill (never backwards); the single source of
   * the Destinations "last sent" and of the setup `ready` check. `null` = none yet.
   */
  capiLastSentAt: timestamp(timestampConfig),
}

/** Messenger and Instagram only; WhatsApp reuses `IntegrationWhatsapp.businessId`. */
export const metaCapiBusinessIdColumn = {
  capiBusinessId: text(),
}
