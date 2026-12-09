"use server"

import { platformCredentialService } from "@chatbotx.io/business"
import {
  type InstagramCredential,
  instagramCredentialUpdateSchema,
} from "@chatbotx.io/database/partials"

import { authActionClient } from "@/lib/safe-action"
import { credentialScopeSchema, resolveCredentialScopedUserId } from "../scope"

/**
 * The old Instagram app secret to keep: a typed value replaces it, a blank
 * field keeps the stored one (the form never reads secrets back), and it is
 * dropped once the credential is no longer a Unified Login one.
 */
const resolveLegacyClientSecret = async (props: {
  userId: string | undefined
  typed: string | undefined
  unifiedLoginConfigId: string | undefined
}): Promise<string | undefined> => {
  if (!props.unifiedLoginConfigId) {
    return
  }
  if (props.typed) {
    return props.typed
  }
  const stored = await platformCredentialService.findDecrypted({
    userId: props.userId,
    type: "instagram",
  })
  return stored?.config.legacyClientSecret || undefined
}

export const updateInstagramSettingAction = authActionClient
  .bindArgsSchemas([credentialScopeSchema])
  .inputSchema(instagramCredentialUpdateSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scope], parsedInput }) => {
    const scopedUserId = await resolveCredentialScopedUserId(ctx.user, scope)
    const unifiedLoginConfigId = parsedInput.unifiedLoginConfigId || undefined
    const legacyClientSecret = await resolveLegacyClientSecret({
      userId: scopedUserId,
      typed: parsedInput.legacyClientSecret,
      unifiedLoginConfigId,
    })
    const config: InstagramCredential = {
      clientId: parsedInput.clientId,
      version: parsedInput.version,
      verifyToken: parsedInput.verifyToken,
      clientSecret: parsedInput.clientSecret,
      unifiedLoginConfigId,
      ...(legacyClientSecret ? { legacyClientSecret } : {}),
    }

    await platformCredentialService.upsert({
      userId: scopedUserId,
      type: "instagram",
      config,
    })
  })
