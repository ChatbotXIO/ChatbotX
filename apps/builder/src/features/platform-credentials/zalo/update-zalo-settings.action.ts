"use server"

import { platformCredentialService } from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { zaloCredentialUpdateSchema } from "@chatbotx.io/database/partials"
import { getTranslations } from "next-intl/server"
import { authActionClient } from "@/lib/safe-action"
import { credentialScopeSchema, resolveCredentialScopedUserId } from "../scope"

export const updateZaloSettingsAction = authActionClient
  .bindArgsSchemas([credentialScopeSchema])
  .inputSchema(zaloCredentialUpdateSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scope], parsedInput }) => {
    const scopedUserId = await resolveCredentialScopedUserId(ctx.user, scope)

    // A blank secret keeps the stored one (the form never reads it back), but
    // only for the same App ID: a stored secret never pairs with a new one.
    // `strict`, so a transient read/decrypt failure aborts the save instead of
    // dropping a secret. With both secrets typed, no readable row is needed.
    const hasBothSecrets = Boolean(
      parsedInput.clientSecret && parsedInput.verifyToken,
    )
    const stored = await platformCredentialService.findDecrypted({
      userId: scopedUserId,
      type: "zalo",
      strict: !hasBothSecrets,
    })
    const sameApp =
      stored?.config.clientId === parsedInput.clientId ? stored : undefined

    const clientSecret =
      parsedInput.clientSecret || sameApp?.config.clientSecret
    if (!clientSecret) {
      const t = await getTranslations()
      throw new ChatbotXException(
        t("fields.oaSecretKey.appSecretRequired"),
        "zalo.appSecretRequired",
        422,
      )
    }
    // A value saved before the form named it the OA Secret Key is not kept.
    const storedKey = sameApp?.publicConfig.hasVerifyToken
      ? sameApp.config.verifyToken
      : ""
    const verifyToken = parsedInput.verifyToken || storedKey
    const isSameKey = verifyToken !== "" && verifyToken === storedKey

    await platformCredentialService.upsert({
      userId: scopedUserId,
      type: "zalo",
      config: {
        clientId: parsedInput.clientId,
        version: parsedInput.version,
        verifyToken,
        clientSecret,
      },
      // An unchanged key stays verified; a new one is verified by Zalo's next event.
      ...(isSameKey && {
        isVerified: sameApp?.isVerified,
        verifiedAt: sameApp?.verifiedAt,
      }),
    })
  })
