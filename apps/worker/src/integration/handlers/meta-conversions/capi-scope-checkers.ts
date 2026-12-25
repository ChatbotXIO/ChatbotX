import {
  type CapiScopeCheckInput,
  type MetaConversionsChannel,
  type MetaConversionsIntegrationByChannel,
  metaConversionsService,
  platformCredentialService,
  resolveCredentialOwnerIdForWorkspace,
  WHATSAPP_CAPI_SCOPE,
} from "@chatbotx.io/business"
import {
  debugToken as debugInstagramFacebookToken,
  hasInstagramManageEventsScope,
  toAppAccessToken as toInstagramFacebookAppAccessToken,
} from "@chatbotx.io/integration-instagram-facebook"
import {
  debugToken as debugMessengerToken,
  hasPageEventsScope,
} from "@chatbotx.io/integration-messenger"
import { debugTokenOrThrow } from "@chatbotx.io/integration-whatsapp/api/auth"
import { grantedScopesForWaba } from "@chatbotx.io/integration-whatsapp/api/granted-scopes"
import { toAppAccessToken as toMessengerAppAccessToken } from "@chatbotx.io/sdk"

/**
 * Shared CAPI scope checkers, extracted out of `send-meta-capi-event.ts` (Phase 3) so
 * `send-conversion-event.ts`'s messenger/instagram CAPI branch can reuse
 * them instead of duplicating them.
 *
 * NOTE (deviation from the plan text): the plan called for moving these into
 * `packages/business/src/meta-conversions/`, but `integrations/messenger`
 * and `integrations/instagram-facebook` both depend on `@chatbotx.io/business`
 * — moving code that imports those integration packages INTO business would
 * create a circular dependency. Both worker handlers already live in
 * `apps/worker`, so a shared module at this layer gets the same "don't
 * duplicate" outcome without the cycle.
 */

type MetaCapiScopeCheckerConfig = {
  credentialType: Extract<
    Parameters<typeof platformCredentialService.resolveForOwner>[0]["type"],
    "messenger" | "instagramFacebook"
  >
  debugToken: (input: {
    inputToken: string
    appAccessToken: string
    version?: string
  }) => Promise<{ scopes?: string[] }>
  toAppAccessToken: (credentials: {
    clientId: string
    clientSecret: string
  }) => string
  hasScope: (scopes: string[] | undefined) => boolean
}

/**
 * Shared implementation for `checkMessengerCapiScope`/`checkInstagramCapiScope`
 * — structurally identical beyond which platform credential/debug-token/
 * scope-check functions to use, driven by the per-channel config below.
 * `checkWhatsappCapiScope` stays a separate function: it debugs the token
 * differently (`debugTokenOrThrow` + `grantedScopesForWaba` over
 * `granular_scopes`, not a `scopes` array + boolean scope-name check).
 */
async function checkMetaCapiScope(
  input: CapiScopeCheckInput,
  storedHasCapiScope: boolean,
  workspaceId: string,
  config: MetaCapiScopeCheckerConfig,
): Promise<boolean> {
  const credential = await platformCredentialService.resolveForOwner({
    ownerId: await resolveCredentialOwnerIdForWorkspace(workspaceId),
    type: config.credentialType,
  })
  if (!credential) {
    return storedHasCapiScope
  }

  const debug = await config.debugToken({
    inputToken: input.accessToken,
    appAccessToken: config.toAppAccessToken(credential.config),
    version: credential.config.version,
  })

  return config.hasScope(debug.scopes)
}

const checkMessengerCapiScope = (
  input: CapiScopeCheckInput,
  storedHasCapiScope: boolean,
  workspaceId: string,
): Promise<boolean> =>
  checkMetaCapiScope(input, storedHasCapiScope, workspaceId, {
    credentialType: "messenger",
    debugToken: debugMessengerToken,
    toAppAccessToken: toMessengerAppAccessToken,
    hasScope: hasPageEventsScope,
  })

const checkInstagramCapiScope = (
  input: CapiScopeCheckInput,
  storedHasCapiScope: boolean,
  workspaceId: string,
): Promise<boolean> =>
  checkMetaCapiScope(input, storedHasCapiScope, workspaceId, {
    credentialType: "instagramFacebook",
    debugToken: debugInstagramFacebookToken,
    toAppAccessToken: toInstagramFacebookAppAccessToken,
    hasScope: hasInstagramManageEventsScope,
  })

/**
 * Worker-local WhatsApp CAPI scope check — mirrors the builder's
 * `hasWhatsappCapiScope` (apps/builder/src/features/integration-whatsapp/libs/capi-scope.ts)
 * without importing across the `@/...` app boundary. The app access token
 * comes from the workspace owner's WhatsApp platform credential
 * (`clientId|clientSecret`), same as the messenger/instagram checkers above.
 */
async function checkWhatsappCapiScope(
  input: CapiScopeCheckInput,
  storedHasCapiScope: boolean,
  workspaceId: string,
): Promise<boolean> {
  const credential = await platformCredentialService.resolveForOwner({
    ownerId: await resolveCredentialOwnerIdForWorkspace(workspaceId),
    type: "whatsapp",
  })
  if (!credential) {
    return storedHasCapiScope
  }

  const appAccessToken = `${credential.config.clientId}|${credential.config.clientSecret}`
  const token = await debugTokenOrThrow(input.accessToken, appAccessToken)
  return grantedScopesForWaba(
    token?.granular_scopes,
    input.resourceId,
  ).includes(WHATSAPP_CAPI_SCOPE)
}

const scopeCheckers = {
  messenger: checkMessengerCapiScope,
  instagram: checkInstagramCapiScope,
  whatsapp: checkWhatsappCapiScope,
} satisfies {
  [TChannel in MetaConversionsChannel]: (
    input: CapiScopeCheckInput,
    storedHasCapiScope: boolean,
    workspaceId: string,
  ) => Promise<boolean>
}

export async function refreshScopeCache<
  TChannel extends MetaConversionsChannel,
>(
  channel: TChannel,
  integration: MetaConversionsIntegrationByChannel[TChannel],
): Promise<MetaConversionsIntegrationByChannel[TChannel]> {
  const refreshed = await metaConversionsService.refreshCapiScopeCache({
    channel,
    integration,
    checkScope: (input) =>
      scopeCheckers[channel](
        input,
        integration.hasCapiScope,
        integration.workspaceId,
      ),
  })

  return refreshed ?? integration
}
