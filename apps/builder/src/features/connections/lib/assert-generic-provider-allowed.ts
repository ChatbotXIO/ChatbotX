import { connectionStateService } from "@chatbotx.io/business"
import { connectSessionService } from "@chatbotx.io/business/connect-session"
import {
  connectionProviderDedicatedOnlyException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import type { IntegrationType } from "@chatbotx.io/database/partials"

/**
 * Providers whose connect lifecycle is owned by a dedicated, permission-gated
 * entry point. The generic connections API (private oRPC + public `/v1`) only
 * checks workspace membership / token scope, so it must refuse to mutate these:
 * create, reconnect, rename, refresh, disconnect, and the connect-session
 * targets/cancel endpoints. `verify` and reads stay open.
 *
 * - `line`: the generic connect path cannot register LINE's webhook URL, so it
 *   connects only through the dedicated LINE connect action / public API.
 * - `googleAds`: the `ads` permission and never a platform support session
 *   (`googleAdsActionClient`). v1 has no public API for Google Ads.
 * - `voice`: numbers connect and disconnect through `voiceChannels.*`, which
 *   configure/restore the Twilio number and own the `IntegrationVoice` row; a
 *   generic disconnect would leave the number pointing at a dead inbox.
 * - `sms`: numbers connect and disconnect through the SMS channel's own
 *   procedures, which own the Messaging Service pool and the
 *   `IntegrationSms` rows; a generic disconnect would orphan the pool entry.
 */
const DEDICATED_ONLY_PROVIDERS: ReadonlySet<IntegrationType> = new Set([
  "googleAds",
  "line",
  "sms",
  "voice",
] satisfies IntegrationType[])

/** Throws a typed 403 when `provider` may only be managed from its dedicated entry point. */
export const assertGenericProviderAllowed = (
  provider: IntegrationType,
): void => {
  if (DEDICATED_ONLY_PROVIDERS.has(provider)) {
    throw connectionProviderDedicatedOnlyException(provider)
  }
}

/** Resolves the connection (workspace-scoped, 404 if missing), applies the guard to its provider and returns it. */
export const assertConnectionProviderAllowed = async (input: {
  connectionId: string
  workspaceId: string
}) => {
  const connection = await connectionStateService.getForWorkspace({
    id: input.connectionId,
    workspaceId: input.workspaceId,
  })
  if (!connection) {
    throw notFoundException("Connection not found")
  }
  assertGenericProviderAllowed(connection.provider)
  return connection
}

/**
 * Providers whose connect sessions belong to their own same-tab flow, not to
 * the generic connections API. The generic API reports them as missing.
 *
 * - `whatsapp`: Embedded Signup completes on the server and stores a result
 *   only its own return pages read.
 */
const DEDICATED_SESSION_PROVIDERS: ReadonlySet<IntegrationType> = new Set([
  "whatsapp",
] satisfies IntegrationType[])

/** Throws a 404 when the session belongs to a provider's dedicated connect flow. */
export const assertGenericSessionVisible = (session: {
  provider: IntegrationType
}): void => {
  if (DEDICATED_SESSION_PROVIDERS.has(session.provider)) {
    throw notFoundException("Connect session not found")
  }
}

/** Resolves the connect session (workspace-scoped, 404 if missing), applies the guard to its provider and returns it. */
export const assertSessionProviderAllowed = async (input: {
  sessionId: string
  workspaceId: string
}) => {
  const session = await connectSessionService.findByIdForWorkspace({
    id: input.sessionId,
    workspaceId: input.workspaceId,
  })
  if (!session) {
    throw notFoundException("Connect session not found")
  }
  assertGenericSessionVisible(session)
  assertGenericProviderAllowed(session.provider)
  return session
}
