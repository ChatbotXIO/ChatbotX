import "server-only"

import {
  instagramIntegrationService,
  platformCredentialService,
} from "@chatbotx.io/business"
import { CONNECTION_REGISTRY } from "@chatbotx.io/connections"
import type {
  InstagramCredential,
  IntegrationType,
} from "@chatbotx.io/database/partials"
import type {
  ConnectionModel,
  ConnectSessionModel,
} from "@chatbotx.io/database/types"
import {
  defaultInstagramLoginType,
  type InstagramLoginType,
  instagramCredentialForLogin,
  instagramLoginTypeFromAuthorizeUrl,
  resolveInstagramReconnectApp,
} from "@chatbotx.io/integration-instagram/apis/login-type"
import { buildProviderCallbackUrl } from "@/lib/provider-origin"

/**
 * The registered OAuth `redirect_uri` path per provider — matches the
 * existing per-provider `case` branches in
 * `apps/builder/src/app/integrations/[...integration]/callback.ts` exactly.
 * Most `IntegrationType` keys are already the callback slug (`messenger`,
 * `instagram`, `tiktok`, `zalo`); four are camelCase registry keys with a
 * kebab-case callback path already registered with the provider (changing
 * either would need a new `redirect_uri` allow-listed with each provider,
 * so this map — not a generic `camelCase -> kebab-case` transform — is the
 * source of truth).
 */
export const OAUTH_CALLBACK_SLUG: Partial<Record<IntegrationType, string>> = {
  instagramFacebook: "instagram-facebook",
  googleAds: "google-ads",
  googleCalendar: "google-calendar",
  googleSheets: "google-sheets",
}

/**
 * Resolves the tenant-aware platform credential + callback URL an OAuth
 * connect (`startSession`/`reconnect`) needs, for whichever `IntegrationType`
 * the caller wants to connect. `ownerId` is pre-resolved by the caller —
 * `resolveOwnerForWorkspace` for a workspace-token request (no interactive
 * user), `resolvePlatformOwnerId` for a signed-in builder session — so this
 * helper stays auth-context-agnostic and is shared by the public and private
 * routers.
 *
 * Returns `null` when the provider isn't OAuth-configured (no
 * `credentialType` registered, e.g. a credential-strategy or built-in
 * provider) or the owner has no credential configured for it yet.
 *
 * `instagramLoginType` (Instagram only) picks the app of one login; without
 * it the credential's default login is used. `null` too when the credential
 * does not offer the requested login.
 */
export async function resolveOAuthCredential(input: {
  provider: IntegrationType
  ownerId: string
  instagramLoginType?: InstagramLoginType
}): Promise<{
  credential: Record<string, unknown>
  callbackUrl: string
} | null> {
  const adapter = CONNECTION_REGISTRY[input.provider]
  if (!adapter?.credentialType) {
    return null
  }
  const resolved = await platformCredentialService.resolveForOwner({
    ownerId: input.ownerId,
    type: adapter.credentialType,
  })
  if (!resolved) {
    return null
  }
  const credential = credentialForConnect({
    provider: input.provider,
    // `CredentialByType[T]` is provider-specific and this call site is
    // deliberately generic across every `IntegrationType` — same erasure
    // `ConnectionCredential = unknown` already models on the SDK side.
    config: resolved.config as Record<string, unknown>,
    instagramLoginType: input.instagramLoginType,
  })
  if (!credential) {
    return null
  }
  const slug = OAUTH_CALLBACK_SLUG[input.provider] ?? input.provider
  const callbackUrl = await buildProviderCallbackUrl(
    resolved,
    `/integrations/${slug}/callback`,
  )
  return { credential, callbackUrl }
}

/**
 * Whether `resolveOAuthCredential` would find a credential for this owner,
 * without decrypting it: the cached, id-only lookup of the row it would use.
 * Unlike `resolveOAuthCredential` a database or cache failure is thrown, never
 * reported as "not configured". Instagram needs no login-type check here: a
 * credential always offers its own default login (`defaultInstagramLoginType`).
 */
export async function hasOAuthCredential(input: {
  provider: IntegrationType
  ownerId: string
}): Promise<boolean> {
  const type = CONNECTION_REGISTRY[input.provider]?.credentialType
  if (!type) {
    return false
  }
  return (
    (await platformCredentialService.resolveEffectiveCredentialId({
      ownerId: input.ownerId,
      type,
    })) !== null
  )
}

/**
 * The credential an OAuth connect sends to the provider: Instagram narrows it
 * to the app of one login (Instagram Login or Unified Login); every other
 * provider uses it as stored.
 */
const credentialForConnect = (input: {
  provider: IntegrationType
  config: Record<string, unknown>
  instagramLoginType: InstagramLoginType | undefined
}): Record<string, unknown> | null => {
  if (input.provider !== "instagram") {
    return input.config
  }
  const credential = input.config as InstagramCredential
  return instagramCredentialForLogin(
    credential,
    input.instagramLoginType ?? defaultInstagramLoginType(credential),
  )
}

/**
 * The Instagram login a connect session started with, read back from the
 * authorize URL it stored, so its callback exchanges the code with the same
 * app. `undefined` for any other session (the credential's default applies).
 */
export const sessionInstagramLoginType = (
  session: Pick<ConnectSessionModel, "provider" | "nextAction">,
): InstagramLoginType | undefined => {
  if (
    session.provider !== "instagram" ||
    session.nextAction?.type !== "open_url"
  ) {
    return
  }
  return instagramLoginTypeFromAuthorizeUrl(session.nextAction.url) ?? undefined
}

/**
 * `resolveOAuthCredential` for reconnecting one connection. An Instagram
 * channel reconnects with the login it was connected with (the same choice
 * the builder's Reconnect button makes), so a "Login with Instagram" channel
 * is not moved to Unified Login; when the credential no longer offers that
 * login it falls back to the credential's default.
 */
export async function resolveReconnectOAuthCredential(input: {
  connection: Pick<ConnectionModel, "provider" | "inboxId" | "workspaceId">
  ownerId: string
}): ReturnType<typeof resolveOAuthCredential> {
  const instagramLoginType = await instagramReconnectLoginType(input)
  if (instagramLoginType) {
    const resolved = await resolveOAuthCredential({
      provider: input.connection.provider,
      ownerId: input.ownerId,
      instagramLoginType,
    })
    if (resolved) {
      return resolved
    }
  }
  return await resolveOAuthCredential({
    provider: input.connection.provider,
    ownerId: input.ownerId,
  })
}

const instagramReconnectLoginType = async (input: {
  connection: Pick<ConnectionModel, "provider" | "inboxId" | "workspaceId">
  ownerId: string
}): Promise<InstagramLoginType | undefined> => {
  const { connection } = input
  if (connection.provider !== "instagram" || !connection.inboxId) {
    return
  }
  const [credential, integration] = await Promise.all([
    platformCredentialService.resolveForOwner({
      ownerId: input.ownerId,
      type: "instagram",
    }),
    instagramIntegrationService
      .findByInboxIdForWorkspace({
        inboxId: connection.inboxId,
        workspaceId: connection.workspaceId,
      })
      .catch(() => null),
  ])
  if (!(credential && integration)) {
    return
  }
  return resolveInstagramReconnectApp({
    credential: credential.config,
    auth: integration.auth as Parameters<
      typeof resolveInstagramReconnectApp
    >[0]["auth"],
  }).loginType
}
