import { encryptedDataSchema, encryptUtils } from "@chatbotx.io/encryption"
import { oauth2AuthSchema } from "@chatbotx.io/sdk"
import type { WorkspaceAuthCodec } from "../connection/store-bindings"
import { resolveCredentialOwnerIdForWorkspace } from "../google-ads/owner"
import { logger } from "../logger"
import { platformCredentialService } from "../platform-credential/service"

/** Ties the encrypted auth to its workspace: copied elsewhere it does not decrypt. */
const authAad = (workspaceId: string) => `leadConnector:${workspaceId}`

/**
 * The secret now configured for the app that issued the tokens, so a rotated
 * secret keeps existing connections working: the credential owner's own app,
 * then the platform default. `undefined` when neither has this client id or the
 * lookup fails; the stored secret is then still the best one there is.
 */
const findConfiguredClientSecret = async (
  workspaceId: string,
  clientId: string,
): Promise<string | undefined> => {
  try {
    const ownerId = await resolveCredentialOwnerIdForWorkspace(workspaceId)
    const own = await platformCredentialService.findDecryptedForUser({
      userId: ownerId,
      type: "leadConnector",
      requireOwnCredential: true,
    })
    if (own?.config.clientId === clientId) {
      return own.config.clientSecret
    }
    const platform = await platformCredentialService.findDecryptedPlatform({
      type: "leadConnector",
    })
    return platform?.config.clientId === clientId
      ? platform.config.clientSecret
      : undefined
  } catch (err) {
    logger.warn(
      { err, workspaceId },
      "Could not look up the LeadConnector app keys; using the stored secret",
    )
    return
  }
}

/** The whole auth value (tokens and client secret) is stored encrypted. */
export const leadConnectorAuthCodec: WorkspaceAuthCodec = {
  encode: (auth, workspaceId) =>
    encryptUtils.encryptObject(auth, authAad(workspaceId)),
  resolvesClientSecret: true,
  decode: async (stored, workspaceId, options) => {
    const auth = await encryptUtils.decryptObject(
      encryptedDataSchema.parse(stored),
      oauth2AuthSchema,
      authAad(workspaceId),
    )
    if (options?.storedSecretOnly) {
      return auth
    }
    const clientSecret = await findConfiguredClientSecret(
      workspaceId,
      auth.clientId,
    )
    return clientSecret ? { ...auth, clientSecret } : auth
  },
}
