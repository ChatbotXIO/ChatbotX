"use server"

import { platformCredentialService } from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { leadConnectorCredentialUpdateSchema } from "@chatbotx.io/database/partials"
import { getTranslations } from "next-intl/server"

import { authActionClient } from "@/lib/safe-action"
import { credentialScopeSchema, resolveCredentialScopedUserId } from "../scope"

export const updateLeadConnectorSettingsAction = authActionClient
  .bindArgsSchemas([credentialScopeSchema])
  .inputSchema(leadConnectorCredentialUpdateSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scope], parsedInput }) => {
    const scopedUserId = await resolveCredentialScopedUserId(ctx.user, scope)
    const { clientId } = parsedInput

    // A blank secret keeps the stored one (the form never reads it back), but
    // only for the same client id: a stored secret never pairs with a new one.
    // `strict`, so a transient read/decrypt failure aborts the save.
    let { clientSecret } = parsedInput
    if (!clientSecret) {
      const stored = await platformCredentialService.findDecrypted({
        userId: scopedUserId,
        type: "leadConnector",
        strict: true,
      })
      if (stored?.config.clientId === clientId) {
        clientSecret = stored.config.clientSecret
      }
    }
    if (!clientSecret) {
      const t = await getTranslations()
      throw new ChatbotXException(
        t("fields.clientSecret.required"),
        "leadConnector.secretRequired",
        422,
      )
    }

    await platformCredentialService.upsert({
      userId: scopedUserId,
      type: "leadConnector",
      config: { clientId, clientSecret },
    })
  })
