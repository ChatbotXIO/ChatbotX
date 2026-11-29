import { isCapiScopeRequired } from "./capi-scope-policy"
import type {
  MetaConversionsChannel,
  MetaConversionsIntegration,
} from "./schema"

/**
 * What the Conversions API tab shows: manage it (`connected`), connect it
 * (`notConnected`), or — only for a row set up before the dedicated connect
 * existed whose stored permission has lapsed — keep its settings and ask the
 * admin to `reconnect`. A dedicated connect stores a token and a dataset
 * together, so it never lapses into `reconnect`.
 */
export const capiConnectionStates = [
  "connected",
  "reconnect",
  "notConnected",
] as const

export type CapiConnection = (typeof capiConnectionStates)[number]

/**
 * Presence of the dedicated token, never the token itself: callers that only
 * need the state (public API, Ads tab) must not have to load ciphertext.
 */
export type CapiConnectionRow = {
  capiDisconnectedAt: Date | null
  hasCapiAccessToken: boolean
  datasetId: string | null
  hasCapiScope: boolean
}

/**
 * Derives the connection state from stored columns only — no Meta call.
 *
 * Rows connected before the dedicated connect existed carry no token of their
 * own and send with the channel token, so a dataset plus the stored scope flag
 * (or a channel exempt from the scope, see `capi-scope-policy`) still reads as
 * connected. A user disconnect wins over everything else. A dataset with
 * neither a token nor the scope is a setup whose permission lapsed: its settings
 * are kept and the admin reconnects, rather than starting over.
 */
export function resolveCapiConnection(
  channel: MetaConversionsChannel,
  row: CapiConnectionRow,
): CapiConnection {
  if (row.capiDisconnectedAt || !row.datasetId) {
    return "notConnected"
  }

  const sendsWithChannelToken =
    row.hasCapiScope || !isCapiScopeRequired(channel)

  return row.hasCapiAccessToken || sendsWithChannelToken
    ? "connected"
    : "reconnect"
}

/**
 * The connection state of a loaded integration row. Only the *presence* of the
 * encrypted token is read, so a page can derive the state server-side and pass
 * plain booleans and ids down to a client component — the ciphertext never
 * leaves the server.
 */
export function resolveIntegrationCapiConnection(
  channel: MetaConversionsChannel,
  integration: Pick<
    MetaConversionsIntegration,
    "capiDisconnectedAt" | "capiAccessToken" | "datasetId" | "hasCapiScope"
  >,
): CapiConnection {
  return resolveCapiConnection(channel, {
    capiDisconnectedAt: integration.capiDisconnectedAt,
    hasCapiAccessToken: Boolean(integration.capiAccessToken),
    datasetId: integration.datasetId,
    hasCapiScope: integration.hasCapiScope,
  })
}
