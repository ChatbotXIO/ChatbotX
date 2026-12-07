import type { EncryptedData } from "@chatbotx.io/encryption"
import type { MetaCapiConnectionMethod } from "../../partials/meta-capi-setup"

/**
 * The columns a Conversions API connect or disconnect writes, one definition for
 * the three channel integration tables (each repository keeps its own typed
 * writer, its workspace filter and its lock).
 */

/** A successful connect: dataset and token stored, the disconnect flag and the last connect failure cleared. */
export const capiConnectValues = (input: {
  datasetId: string
  capiAccessToken: EncryptedData
  capiConnectionMethod: MetaCapiConnectionMethod
  /** The member who connected it; null for a token caller. */
  capiSettingsUpdatedById: string | null
}) => ({
  datasetId: input.datasetId,
  capiAccessToken: input.capiAccessToken,
  capiDisconnectedAt: null,
  capiConnectionMethod: input.capiConnectionMethod,
  capiSettingsUpdatedById: input.capiSettingsUpdatedById,
  capiSettingsUpdatedAt: new Date(),
  capiLastConnectFailedAt: null,
  capiLastConnectFailureCode: null,
})

/**
 * A deliberate disconnect: the token goes, and it ends an earlier failed connect
 * (the destination reads "Not connected", not "Connection failed").
 */
export const capiDisconnectValues = (capiDisconnectedAt: Date) => ({
  capiDisconnectedAt,
  capiAccessToken: null,
  capiConnectionMethod: null,
  capiLastConnectFailedAt: null,
  capiLastConnectFailureCode: null,
})

/** Back to connected: the last connect failure no longer applies. */
export const capiReconnectedValues = {
  capiDisconnectedAt: null,
  capiLastConnectFailedAt: null,
  capiLastConnectFailureCode: null,
}
