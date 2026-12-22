"use server"

import { platformCredentialService } from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { tiktokAdsCredentialUpdateSchema } from "@chatbotx.io/database/partials"
import { getTranslations } from "next-intl/server"

import { authActionClient } from "@/lib/safe-action"
import { credentialScopeSchema, resolveCredentialScopedUserId } from "../scope"

export const updateTiktokAdsSettingsAction = authActionClient
  .bindArgsSchemas([credentialScopeSchema])
  .inputSchema(tiktokAdsCredentialUpdateSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scope], parsedInput }) => {
    const scopedUserId = await resolveCredentialScopedUserId(ctx.user, scope)

    // A blank secret keeps the stored one (the form never reads it back), but
    // only for the same App ID: a stored secret never pairs with a new one.
    // `strict`, so a transient read/decrypt failure aborts the save instead of
    // dropping the secret.
    const stored = parsedInput.secret
      ? undefined
      : (
          await platformCredentialService.findDecrypted({
            userId: scopedUserId,
            type: "tiktokAds",
            strict: true,
          })
        )?.config
    const secret =
      parsedInput.secret ||
      (stored?.appId === parsedInput.appId ? stored.secret : undefined)
    if (!secret) {
      const t = await getTranslations()
      throw new ChatbotXException(
        t("fields.tiktokAds.secretRequired"),
        "tiktokAds.secretRequired",
        422,
      )
    }

    await platformCredentialService.upsert({
      userId: scopedUserId,
      type: "tiktokAds",
      config: {
        appId: parsedInput.appId,
        secret,
        authorizationUrl: parsedInput.authorizationUrl,
      },
    })
  })
