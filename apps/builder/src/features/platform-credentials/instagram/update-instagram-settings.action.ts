"use server"

import { platformCredentialService } from "@chatbotx.io/business"
import {
  type InstagramCredential,
  type InstagramCredentialUpdate,
  instagramCredentialUpdateSchema,
} from "@chatbotx.io/database/partials"

import { authActionClient } from "@/lib/safe-action"
import { credentialScopeSchema, resolveCredentialScopedUserId } from "../scope"

type InstagramLoginApp = Pick<
  InstagramCredential,
  "legacyClientId" | "legacyClientSecret"
>

/**
 * The Instagram Login app kept next to a Unified Login (Meta) app. Only a
 * Unified Login credential keeps one: without a configuration `clientId` is
 * the Instagram app itself, and the form shows these fields only once a
 * configuration is entered. The form reads the App ID back, so a blank one
 * removes it; it never reads secrets back, so a blank secret keeps the stored
 * one.
 */
const resolveInstagramLoginApp = async (props: {
  userId: string | undefined
  input: InstagramCredentialUpdate
}): Promise<InstagramLoginApp> => {
  const { input } = props
  if (!input.unifiedLoginConfigId) {
    return {}
  }
  const legacyClientSecret =
    input.legacyClientSecret ||
    (
      await platformCredentialService.findDecrypted({
        userId: props.userId,
        type: "instagram",
      })
    )?.config.legacyClientSecret
  return {
    ...(input.legacyClientId ? { legacyClientId: input.legacyClientId } : {}),
    ...(legacyClientSecret ? { legacyClientSecret } : {}),
  }
}

export const updateInstagramSettingAction = authActionClient
  .bindArgsSchemas([credentialScopeSchema])
  .inputSchema(instagramCredentialUpdateSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scope], parsedInput }) => {
    const scopedUserId = await resolveCredentialScopedUserId(ctx.user, scope)
    const config: InstagramCredential = {
      clientId: parsedInput.clientId,
      version: parsedInput.version,
      verifyToken: parsedInput.verifyToken,
      clientSecret: parsedInput.clientSecret,
      unifiedLoginConfigId: parsedInput.unifiedLoginConfigId || undefined,
      ...(await resolveInstagramLoginApp({
        userId: scopedUserId,
        input: parsedInput,
      })),
    }

    await platformCredentialService.upsert({
      userId: scopedUserId,
      type: "instagram",
      config,
    })
  })
