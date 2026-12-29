"use server"

import {
  messengerIntegrationService,
  platformCredentialService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import {
  generateAuthUrl,
  isSystemUserAuth,
  type MessengerAuthValue,
} from "@chatbotx.io/integration-messenger"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { redirect } from "next/navigation"
import {
  buildReconnectReferer,
  type ReconnectReturnTo,
  reconnectReturnToSchema,
} from "@/lib/channel-reconnect"
import { getOriginUrlFromHeader } from "@/lib/domain"
import { issueOAuthNonce } from "@/lib/oauth-state-nonce"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { buildProviderCallbackUrl } from "@/lib/provider-origin"
import { workspaceActionClient } from "@/lib/safe-action"
import { workspaceSettingsChannelsPath } from "@/lib/workspace/settings-paths"

/**
 * Start an OAuth reconnect for an existing Messenger integration: send the
 * user back through the Facebook dialog with `reconnectIntegrationId` in the
 * OAuth state so the callback refreshes this row's tokens instead of running
 * the page-select connect flow. Mirrors `connectFacebookAds`.
 */
export const reconnectMessengerAction = workspaceActionClient
  .bindArgsSchemas([
    zodBigintAsString(),
    zodBigintAsString(),
    reconnectReturnToSchema.optional(),
  ])
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, integrationId, returnTo],
      ctx,
    }: {
      bindArgsParsedInputs: readonly [
        string,
        string,
        ReconnectReturnTo | undefined,
      ]
      ctx: { workspace: WorkspaceModel }
    }) => {
      const integrationMessenger =
        await messengerIntegrationService.findByIdForWorkspace({
          id: integrationId,
          workspaceId,
        })
      if (!integrationMessenger) {
        throw new ChatbotXException("Integration Messenger not found")
      }
      // A pasted System User token is replaced by pasting a new one, not by a
      // login: send the person to the Update token dialog of that Page. The
      // public API answers the same case with `connectionManualTokenUpdateRequired`.
      if (isSystemUserAuth(integrationMessenger.auth as MessengerAuthValue)) {
        return redirect(
          `${workspaceSettingsChannelsPath(workspaceId)}/messenger?updateToken=${integrationId}`,
        )
      }

      const messengerCredential =
        await platformCredentialService.resolveForOwner({
          ownerId: await resolveOwnerForWorkspace(ctx.workspace),
          type: "messenger",
        })
      if (!messengerCredential) {
        throw new ChatbotXException("Messenger App settings not found")
      }

      const redirectUrl = await buildProviderCallbackUrl(
        messengerCredential,
        "/integrations/messenger/callback",
      )
      const referer = buildReconnectReferer({
        channel: "messenger",
        origin: await getOriginUrlFromHeader(),
        returnTo,
        workspaceId,
      })

      const authUrl = generateAuthUrl({
        clientId: messengerCredential.config.clientId,
        version: messengerCredential.config.version,
        redirectUrl,
        stateParams: {
          workspaceId,
          referer,
          reconnectIntegrationId: integrationId,
          // Binds the round trip to this browser: the callback only stores
          // the grant when the httpOnly cookie carries the same nonce.
          nonce: await issueOAuthNonce(),
        },
      })

      return redirect(authUrl)
    },
  )
