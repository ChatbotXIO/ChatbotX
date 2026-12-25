import { messengerIntegrationService } from "@chatbotx.io/business"
import {
  integration as integrationMessenger,
  isRevokedTokenError,
  isSystemUserAuth,
  type MessengerAuthValue,
} from "@chatbotx.io/integration-messenger"
import { logger } from "../../lib/logger"
import { refreshWithErrorHandling, runRefreshBatch } from "./refresh-runner"

const BATCH_SIZE = 50
const REFRESH_LOCK_TIMEOUT_SECONDS = 10

async function refreshOne(integration: {
  id: string
  workspaceId: string
}): Promise<void> {
  if (!integrationMessenger.refreshAuth) {
    return
  }

  // The token the attempt started from: a failure is recorded only while the
  // Page still holds it, so a stale failure never lands on a re-connected or
  // converted Page.
  let attemptedAccessToken: string | undefined
  await refreshWithErrorHandling<MessengerAuthValue>({
    id: integration.id,
    workspaceId: integration.workspaceId,
    provider: "messenger",
    label: "refreshMessengerTokens",
    lockKey: `auth:refresh:messenger:${integration.id}`,
    lockTimeout: REFRESH_LOCK_TIMEOUT_SECONDS,
    refresh: async () => {
      const current = await messengerIntegrationService.findByIdForWorkspace({
        id: integration.id,
        workspaceId: integration.workspaceId,
      })
      if (!current) {
        return
      }

      const auth = current.auth as MessengerAuthValue
      // Re-checked after the lock and reload: the row may have been converted
      // to a pasted System User token since the selector listed it.
      if (isSystemUserAuth(auth)) {
        return
      }
      attemptedAccessToken = auth.tokens?.accessToken
      const refreshedAuth = await integrationMessenger.refreshAuth?.({ auth })
      if (!refreshedAuth) {
        throw new Error("Messenger refreshAuth returned no auth")
      }
      return {
        auth: refreshedAuth,
        expectedAccessToken: auth.tokens?.accessToken,
      }
    },
    apply: (newAuth, expectedAccessToken) =>
      messengerIntegrationService.saveRefreshedAuth({
        id: integration.id,
        workspaceId: integration.workspaceId,
        auth: newAuth,
        expectedAccessToken,
      }),
    markError: (error) =>
      messengerIntegrationService.markTokenRefreshError({
        id: integration.id,
        workspaceId: integration.workspaceId,
        error: error instanceof Error ? error.message : String(error),
        isRevoked: isRevokedTokenError(error),
        expectedAccessToken: attemptedAccessToken,
      }),
    auditDetail: "auto-refreshed the Messenger channel token",
  })
}

export async function refreshMessengerTokens(): Promise<void> {
  if (!integrationMessenger.refreshAuth) {
    logger.warn("[refreshMessengerTokens] integration does not support refresh")
    return
  }

  const integrations =
    await messengerIntegrationService.findAllForTokenRefresh()

  await runRefreshBatch(integrations, refreshOne, BATCH_SIZE)
}
