"use server"

import {
  integrationThreadsService,
  platformCredentialService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { generateAuthUrl } from "@chatbotx.io/integration-threads"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { redirect } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { assertSuperAdminPermission } from "@/lib/auth/assert-workspace-super-admin"
import {
  buildReconnectReferer,
  reconnectReturnToSchema,
} from "@/lib/channel-reconnect"
import { getOriginUrlFromHeader } from "@/lib/domain"
import { withOAuthNonce } from "@/lib/oauth-state-nonce"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { buildProviderCallbackUrl } from "@/lib/provider-origin"
import { workspaceActionClient } from "@/lib/safe-action"

const THREADS_CALLBACK_PATH = "/integrations/threads/callback"

export const reconnectThreadsAction = workspaceActionClient
  .bindArgsSchemas([
    zodBigintAsString(),
    zodBigintAsString(),
    reconnectReturnToSchema.optional(),
  ])
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, integrationId, returnTo],
      ctx,
    }) => {
      // The callback re-checks the same permission before the code exchange.
      await assertSuperAdminPermission(ctx.workspaceMemberPermissions)
      const t = await getTranslations()
      const integrationThreads =
        await integrationThreadsService.findByIdForWorkspace({
          id: integrationId,
          workspaceId,
        })
      if (!integrationThreads) {
        throw new ChatbotXException(t("channels.reconnect.errors.notFound"))
      }

      const credential = await platformCredentialService.resolveForOwner({
        ownerId: await resolveOwnerForWorkspace(ctx.workspace),
        type: "threads",
      })
      if (!credential) {
        throw new ChatbotXException(t("messages.needToAddSettings"))
      }

      const referer = buildReconnectReferer({
        channel: "threads",
        origin: await getOriginUrlFromHeader(),
        returnTo,
        workspaceId,
      })

      // Must match the redirect_uri used at authorize time — the tenant's
      // custom domain for a tenant-owned credential, else the broker.
      const redirectUrl = await buildProviderCallbackUrl(
        credential,
        THREADS_CALLBACK_PATH,
      )

      return redirect(
        generateAuthUrl({
          clientId: credential.config.clientId,
          redirectUrl,
          stateParams: await withOAuthNonce(THREADS_CALLBACK_PATH, {
            workspaceId,
            referer,
            reconnectIntegrationId: integrationId,
          }),
        }),
      )
    },
  )
