"use server"

import { platformCredentialService } from "@chatbotx.io/business"
import {
  type InstagramCredential,
  type InstagramCredentialUpdate,
  instagramCredentialUpdateSchema,
} from "@chatbotx.io/database/partials"
import { getTranslations } from "next-intl/server"
import { returnValidationErrors } from "next-safe-action"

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
 * removes it, but the secret stays so webhooks of channels connected through
 * that app keep verifying. It never reads secrets back, so a blank secret
 * keeps the stored one, unless the App ID changed: a secret belongs to one
 * app. `null` when an App ID is left without a secret.
 */
const resolveInstagramLoginApp = async (props: {
  userId: string | undefined
  input: InstagramCredentialUpdate
}): Promise<InstagramLoginApp | null> => {
  const { input } = props
  if (!input.unifiedLoginConfigId) {
    return {}
  }
  const legacyClientSecret =
    input.legacyClientSecret ||
    (await storedSecretFor({
      userId: props.userId,
      legacyClientId: input.legacyClientId,
    }))
  if (!input.legacyClientId) {
    return legacyClientSecret ? { legacyClientSecret } : {}
  }
  if (!legacyClientSecret) {
    return null
  }
  return { legacyClientId: input.legacyClientId, legacyClientSecret }
}

/**
 * The stored secret, unless it belongs to another App ID than the one being
 * saved. A secret stored without an App ID is the old Instagram app's, which
 * is the app an admin enters next.
 */
const storedSecretFor = async (props: {
  userId: string | undefined
  legacyClientId: string | undefined
}): Promise<string | undefined> => {
  const stored = (
    await platformCredentialService.findDecrypted({
      userId: props.userId,
      type: "instagram",
    })
  )?.config
  const storedClientId = stored?.legacyClientId
  if (
    props.legacyClientId &&
    storedClientId &&
    storedClientId !== props.legacyClientId
  ) {
    return
  }
  return stored?.legacyClientSecret
}

export const updateInstagramSettingAction = authActionClient
  .bindArgsSchemas([credentialScopeSchema])
  .inputSchema(instagramCredentialUpdateSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scope], parsedInput }) => {
    const scopedUserId = await resolveCredentialScopedUserId(ctx.user, scope)
    const instagramLoginApp = await resolveInstagramLoginApp({
      userId: scopedUserId,
      input: parsedInput,
    })
    if (!instagramLoginApp) {
      const t = await getTranslations()
      return returnValidationErrors(instagramCredentialUpdateSchema, {
        legacyClientSecret: { _errors: [t("validation.form.required")] },
      })
    }
    const config: InstagramCredential = {
      clientId: parsedInput.clientId,
      version: parsedInput.version,
      verifyToken: parsedInput.verifyToken,
      clientSecret: parsedInput.clientSecret,
      unifiedLoginConfigId: parsedInput.unifiedLoginConfigId || undefined,
      ...instagramLoginApp,
    }

    await platformCredentialService.upsert({
      userId: scopedUserId,
      type: "instagram",
      config,
    })
  })
