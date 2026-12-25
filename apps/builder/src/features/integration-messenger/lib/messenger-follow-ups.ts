import "server-only"

import {
  messengerIntegrationService,
  resolveTenantSettings,
  tagSyncService,
  workspaceService,
} from "@chatbotx.io/business"
import { channelTypes } from "@chatbotx.io/database/partials"
import type { IntegrationMessengerModel } from "@chatbotx.io/database/types"
import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger"
import { integration as integrationMessenger } from "@chatbotx.io/integration-messenger"
import { readTokenScopes } from "@chatbotx.io/integration-messenger/apis/token-scopes"
import { toAppAccessToken } from "@chatbotx.io/sdk"
import { runBrandingFollowUps } from "@/features/channel-connect/lib/branding-follow-ups"
import {
  captureConnectScopes,
  grantedScopesOfAuth,
} from "@/features/channel-connect/lib/capture-connect-scopes"
import type { ResolvedConnectSession } from "@/features/channel-connect/lib/resolve-connect-session"
import {
  BRANDING_TITLE,
  getBrandingUrl,
} from "@/features/integration-webchat/lib"
import { logger } from "@/lib/log"

/**
 * What the follow-ups read of the connect context: the workspace and the
 * branding menu entry. A picker session resolves both with the session; the
 * public System User connect builds them without one.
 */
export type MessengerFollowUpContext = Pick<
  ResolvedConnectSession,
  "workspace" | "brandingMenuEntry"
>

/** The follow-up context of a connect that has no picker session to resolve it from. */
export async function resolveMessengerFollowUpContext(
  workspaceId: string,
): Promise<MessengerFollowUpContext> {
  const [workspace, { appUrl }] = await Promise.all([
    workspaceService.findById({ id: workspaceId }),
    resolveTenantSettings({ workspaceId }),
  ])
  return {
    workspace,
    brandingMenuEntry: {
      label: BRANDING_TITLE,
      type: "url",
      url: getBrandingUrl("messenger", appUrl),
    },
  }
}

/**
 * Messenger's post-connect follow-ups, shared by the picker's
 * `connectMessengerPage` and the public System User connect so both leave a
 * Page in the same state: granted-scope capture, persistent-menu branding,
 * workspace-logo push and the tag-sync scan.
 */
export async function runMessengerFollowUps({
  session,
  row: messengerRow,
}: {
  session: MessengerFollowUpContext
  row: IntegrationMessengerModel
}): Promise<void> {
  const auth = messengerRow.auth as MessengerAuthValue
  const integrationRow = { ...messengerRow, auth }

  await captureConnectScopes({
    grantedScopes: await readPageScopes(auth),
    inboxId: messengerRow.inboxId,
    publisherKey: "facebook",
    workspaceId: session.workspace.id,
  })

  const results = await Promise.allSettled([
    runBrandingFollowUps({
      session,
      integrationRow,
      integration: integrationMessenger,
      integrationType: "messenger",
      persistBrandingMenu: messengerRow.persistentMenus.length
        ? undefined
        : (entry) =>
            messengerIntegrationService.seedPersistentMenu({
              id: messengerRow.id,
              entry,
            }),
    }),
    tagSyncService.enqueueChannelScan({
      workspaceId: session.workspace.id,
      channelType: channelTypes.enum.messenger,
      integrationId: messengerRow.id,
    }),
  ])
  const failed = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  )
  if (failed) {
    throw failed.reason
  }
}

/**
 * The page token's granted scopes from `/debug_token` (needs the app token, so
 * it reads the app credentials stored on the row's auth); `null` on any failure.
 * The same reader the Posts Connect tab's permission re-check uses.
 */
async function readPageScopes(
  auth: MessengerAuthValue,
): Promise<string[] | null> {
  const fromMetadata = grantedScopesOfAuth(auth)
  if (fromMetadata) {
    return fromMetadata
  }
  // `debug_token` needs the app token, which an own app saved without its
  // secret cannot build: the scopes then stay unknown.
  if (!auth.clientSecret) {
    return null
  }
  try {
    const result = await readTokenScopes({
      appAccessToken: toAppAccessToken(auth),
      inputToken: auth.tokens.accessToken,
      version: auth.version,
    })
    if (result.kind === "scopes") {
      return result.scopes
    }
    logger.warn(
      { reason: result.kind },
      "Messenger debug_token gave no scopes after connect",
    )
  } catch (err) {
    // The connect already succeeded, so the scopes just stay unknown.
    logger.warn({ err }, "Messenger debug_token failed after connect")
  }
  return null
}
