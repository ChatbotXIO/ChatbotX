import { integrationLeadConnectorRepository } from "@chatbotx.io/database/repositories"
import {
  integration,
  type LeadConnectorAuthValue,
} from "@chatbotx.io/integration-leadconnector"
import type { AuthStore, AuthValue, Context } from "@chatbotx.io/sdk"
import { isActiveConnectionStatus } from "../connection/state"
import { connectionInactiveException, notFoundException } from "../errors"
import { makeAuthStoreForTable } from "../integration-context/auth-store"
import { platformCredentialService } from "../platform-credential/service"
import { leadConnectorAuthCodec } from "./auth-codec"

/** The margin the SDK's own refresh uses (`ensureFreshAuth`). */
const REFRESH_MARGIN_MS = 5 * 60 * 1000

const expiresWithin = (auth: AuthValue, marginMs: number): boolean =>
  auth.authType === "oauth2" &&
  Boolean(auth.tokens.expiresAt) &&
  Date.parse(auth.tokens.expiresAt as string) - Date.now() < marginMs

const needsRefresh = (auth: AuthValue): boolean =>
  expiresWithin(auth, REFRESH_MARGIN_MS)

/** A refresh reads only `auth` and `authStore`; the rest satisfies the type. */
const refreshContext = (
  auth: AuthValue,
  authStore: AuthStore<AuthValue>,
): Context<AuthValue> => ({
  storagePrefix: "",
  auth,
  authStore,
  platform: {
    appUrl: "",
    publicRealtimeUrl: "",
    storageUrl: "",
    publishGuestRealtimeEvent: async () => undefined,
  },
})

/**
 * Refreshes under the shared lock, from the auth read inside it. The SDK is
 * given that auth directly: its own reload falls back to the earlier one when it
 * fails, and that refresh token may already be used.
 */
const refreshUnderLock = async (
  authStore: AuthStore<AuthValue>,
  /** The caller it waited for may have just marked the connection inactive. */
  assertStillActive: () => Promise<unknown>,
): Promise<void> => {
  const run = async () => {
    const auth = await authStore.load()
    if (needsRefresh(auth)) {
      await assertStillActive()
      await integration.ensureFreshAuth(
        refreshContext(auth, {
          load: async () => auth,
          save: authStore.save,
          markOffline: authStore.markOffline,
        }),
        { force: true },
      )
    }
  }
  await (authStore.withLock ? authStore.withLock(run) : run())
}

/** The workspace's row; throws unless its connection may be used. */
const findActiveRow = async (input: { workspaceId: string }) => {
  const row =
    await integrationLeadConnectorRepository.findSummaryByWorkspaceId(input)
  if (!row) {
    throw notFoundException("LeadConnector is not connected")
  }
  if (
    !(row.connectionStatus && isActiveConnectionStatus(row.connectionStatus))
  ) {
    throw connectionInactiveException()
  }
  return row
}

class IntegrationLeadConnectorService {
  async findByWorkspace(input: { workspaceId: string }) {
    const row =
      await integrationLeadConnectorRepository.findSummaryByWorkspaceId(input)
    return row
      ? {
          id: row.id,
          connectionStatus: row.connectionStatus,
          locationName: row.locationName,
        }
      : null
  }

  /**
   * The workspace's auth with a usable access token, refreshing it first when it
   * is about to expire. The only way to get a token: refresh tokens are single
   * use, so refreshing runs under the shared lock and saves the new pair before
   * returning it. A token that is still good takes no lock.
   */
  async getFreshAuth(input: {
    workspaceId: string
  }): Promise<LeadConnectorAuthValue> {
    const row = await findActiveRow(input)
    const authStore = makeAuthStoreForTable<AuthValue>(
      "IntegrationLeadConnector",
      "leadConnector",
      { id: row.id, integrationId: row.integrationId },
      leadConnectorAuthCodec,
    )
    const current = await authStore.load()
    if (!needsRefresh(current)) {
      return current as LeadConnectorAuthValue
    }
    try {
      await refreshUnderLock(authStore, () => findActiveRow(input))
    } catch (error) {
      // A reconnect may have replaced the token while this refresh failed.
      const latest = await authStore.load().catch(() => undefined)
      if (latest && !needsRefresh(latest)) {
        return latest as LeadConnectorAuthValue
      }
      // A passing failure: the stored token still works until it expires. A dead
      // grant has just made the connection inactive, and stays an error.
      if (latest && !expiresWithin(latest, 0)) {
        const isActive = await findActiveRow(input).then(
          () => true,
          () => false,
        )
        if (isActive) {
          return latest as LeadConnectorAuthValue
        }
      }
      throw error
    }
    // Read back: a result discarded for a newer write must not be returned.
    return (await authStore.load()) as LeadConnectorAuthValue
  }

  /** Whether LeadConnector app keys (own or platform) exist for this owner. */
  async isConfigured(input: { ownerId: string }): Promise<boolean> {
    const credential = await platformCredentialService.resolveForOwner({
      ownerId: input.ownerId,
      type: "leadConnector",
    })
    return Boolean(credential)
  }
}

export const integrationLeadConnectorService =
  new IntegrationLeadConnectorService()
