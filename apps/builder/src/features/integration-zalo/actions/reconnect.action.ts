"use server"

import {
  platformCredentialService,
  zaloIntegrationService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { generateAuthUrl } from "@chatbotx.io/integration-zalo"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { redirect } from "next/navigation"
import { assertSuperAdminPermission } from "@/lib/auth/assert-workspace-super-admin"
import type { PermissionsInput } from "@/lib/auth/permission-routes"
import { getOriginUrlFromHeader } from "@/lib/domain"
import { withOAuthNonce } from "@/lib/oauth-state-nonce"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { buildProviderCallbackUrl } from "@/lib/provider-origin"
import { workspaceActionClient } from "@/lib/safe-action"

const ZALO_CALLBACK_PATH = "/integrations/zalo/callback"

/**
 * Start an OAuth reconnect for an existing Zalo OA integration: send the user
 * back through the Zalo permission dialog with `reconnectIntegrationId` in the
 * OAuth state so the callback refreshes this row's tokens instead of running
 * the connect flow. Mirrors `reconnectMessengerAction`.
 */
export const reconnectZaloAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, integrationId],
      ctx,
    }: {
      bindArgsParsedInputs: readonly [string, string]
      ctx: {
        workspace: WorkspaceModel
        workspaceMemberPermissions: PermissionsInput
      }
    }) => {
      // The callback re-checks the same permission before the code exchange.
      await assertSuperAdminPermission(ctx.workspaceMemberPermissions)
      // Throws when the integration does not belong to this workspace.
      await zaloIntegrationService.findById({
        id: integrationId,
        workspaceId,
      })

      const zaloCredential = await platformCredentialService.resolveForOwner({
        ownerId: await resolveOwnerForWorkspace(ctx.workspace),
        type: "zalo",
      })
      if (!zaloCredential) {
        throw new ChatbotXException("Zalo App settings not found")
      }

      // Must match the redirect_uri used at authorize time — the tenant's
      // custom domain for a tenant-owned credential, else the broker.
      const redirectUrl = await buildProviderCallbackUrl(
        zaloCredential,
        ZALO_CALLBACK_PATH,
      )
      const baseUrl = await getOriginUrlFromHeader()
      const referer = new URL(
        `/space/${workspaceId}/settings/channels?channel=zalo`,
        baseUrl,
      ).toString()

      const authUrl = generateAuthUrl({
        clientId: zaloCredential.config.clientId,
        // The authorize URL only carries the app id; the secret is used later
        // by the callback's token exchange, never in the browser redirect.
        clientSecret: "",
        redirectUrl,
        stateParams: await withOAuthNonce(ZALO_CALLBACK_PATH, {
          workspaceId,
          referer,
          reconnectIntegrationId: integrationId,
        }),
      })

      return redirect(authUrl)
    },
  )
