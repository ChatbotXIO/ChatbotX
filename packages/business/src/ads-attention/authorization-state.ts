import type { AdvertisingAuthorizationKind } from "@chatbotx.io/database/partials"
import {
  loadChannelSources,
  loadWorkspaceSource,
  storedAuthorizationState,
} from "../ads-analytics/reporting-sources"
import { integrationGoogleAdsService } from "../integration-google-ads/service"

/**
 * What we hold about the connection behind an access path, without calling
 * the network: reconnect required (invalid, undecodable or expired), connected
 * (with its expiry, null = none), or unknown (nothing stored says, e.g. a
 * removed connection or a TikTok token, which never expires and has no state).
 */
export type AuthorizationState = {
  status: "connected" | "reconnectRequired" | "unknown"
  expiresAt: Date | null
}

/** The states of one authorization kind of a workspace, by authorization id. */
type AuthorizationStateLookup = (authorizationId: string) => AuthorizationState

const UNKNOWN_STATE: AuthorizationState = { status: "unknown", expiresAt: null }

/** Meta's Ads-wide connection: its row's status and stored token (`storedAuthorizationState`, also what Connections shows). */
async function readWorkspaceSourceStates(
  workspaceId: string,
  now: number,
): Promise<AuthorizationStateLookup> {
  const source = await loadWorkspaceSource(workspaceId)
  const state = source ? await storedAuthorizationState(source, now) : null
  return (authorizationId) =>
    state && source?.ref.id === authorizationId ? state : UNKNOWN_STATE
}

/** Meta Click-to-Message channel connections, invalid ones included (one query). */
async function readChannelSourceStates(
  workspaceId: string,
  now: number,
): Promise<AuthorizationStateLookup> {
  const stateBySourceId = new Map<string, AuthorizationState>()
  for (const source of await loadChannelSources(workspaceId)) {
    stateBySourceId.set(
      source.ref.id,
      await storedAuthorizationState(source, now),
    )
  }
  return (authorizationId) =>
    stateBySourceId.get(authorizationId) ?? UNKNOWN_STATE
}

/** Google Ads: one connection per workspace; a lapsed grant (`needs_reauth`) must be reconnected, an unfinished setup still reads. */
async function readGoogleAdsStates(
  workspaceId: string,
): Promise<AuthorizationStateLookup> {
  const setup = await integrationGoogleAdsService.getPublicSetup(workspaceId)
  if (!setup.connected) {
    return () => UNKNOWN_STATE
  }
  const state: AuthorizationState = {
    status:
      setup.readiness === "needs_reauth" ? "reconnectRequired" : "connected",
    expiresAt: null,
  }
  return () => state
}

/** Each authorization kind's one read of its stored connection state. */
const AUTHORIZATION_STATE_READERS: Record<
  AdvertisingAuthorizationKind,
  (workspaceId: string, now: number) => Promise<AuthorizationStateLookup>
> = {
  facebookAdsWorkspace: readWorkspaceSourceStates,
  messagingAdsConnection: readChannelSourceStates,
  googleAds: readGoogleAdsStates,
  tiktokAds: () => Promise.resolve(() => UNKNOWN_STATE),
}

/**
 * The stored connection state of each authorization, in the given order: one
 * read per kind present (no network call). Read by the health check under
 * the account's gate.
 */
export async function readAuthorizationStates(
  workspaceId: string,
  authorizations: readonly { kind: AdvertisingAuthorizationKind; id: string }[],
  now: Date,
): Promise<AuthorizationState[]> {
  const lookupByKind = new Map<
    AdvertisingAuthorizationKind,
    AuthorizationStateLookup
  >()
  for (const kind of new Set(authorizations.map(({ kind }) => kind))) {
    lookupByKind.set(
      kind,
      await AUTHORIZATION_STATE_READERS[kind](workspaceId, now.getTime()),
    )
  }
  return authorizations.map(
    ({ kind, id }) => lookupByKind.get(kind)?.(id) ?? UNKNOWN_STATE,
  )
}
