"use server"

import { platformCredentialService } from "@chatbotx.io/business"

import { authActionClient } from "@/lib/safe-action"
import { credentialScopeSchema, resolveCredentialScopedUserId } from "../scope"

export const deleteLeadConnectorSettingsAction = authActionClient
  .bindArgsSchemas([credentialScopeSchema])
  .action(async ({ ctx, bindArgsParsedInputs: [scope] }) => {
    await platformCredentialService.remove({
      userId: await resolveCredentialScopedUserId(ctx.user, scope, {
        allowWithoutEntitlement: true,
      }),
      type: "leadConnector",
    })
  })
