import { platformCredentialService } from "@chatbotx.io/business"
import { metaDestinationKey } from "@chatbotx.io/business/conversions/destination-key"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { generateCapiAuthUrl as generateInstagramCapiAuthUrl } from "@chatbotx.io/integration-instagram-facebook"
import { generateCapiAuthUrl as generateMessengerCapiAuthUrl } from "@chatbotx.io/integration-messenger"
import { redirect } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { conversionsDestinationPath } from "@/features/conversions/lib/destination-path"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { getOriginUrlFromHeader } from "@/lib/domain"
import { withOAuthNonce } from "@/lib/oauth-state-nonce"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { buildProviderCallbackUrl } from "@/lib/provider-origin"
import type { CapiOAuthChannel } from "./capi-connect-result"
import {
  findCapiIntegration,
  hasCapi,
  integrationNotFoundErrorKey,
} from "./find-capi-integration"

/** What the Facebook dialog needs to know about one channel; the flow itself is channel-agnostic. */
export type CapiOAuthStrategy = {
  credentialType: "messenger" | "instagramFacebook"
  callbackPath: string
  generateAuthUrl: typeof generateMessengerCapiAuthUrl
}

export const capiOAuthStrategies = {
  messenger: {
    credentialType: "messenger",
    callbackPath: "/integrations/messenger/callback",
    generateAuthUrl: generateMessengerCapiAuthUrl,
  },
  instagram: {
    credentialType: "instagramFacebook",
    callbackPath: "/integrations/instagram-facebook/callback",
    generateAuthUrl: generateInstagramCapiAuthUrl,
  },
} satisfies Record<CapiOAuthChannel, CapiOAuthStrategy>

/**
 * The Facebook dialog URL for one channel's Conversions API connect. The state
 * carries a fresh single-use nonce (also set as an httpOnly cookie), so only the
 * browser that pressed Connect can complete the round trip; `stateExtras` adds
 * what is specific to the flow (the single flow names its integration, a batch
 * names none because its ids live in a server-side intent keyed by the nonce).
 */
export async function buildCapiAuthorizeUrl(input: {
  channel: CapiOAuthChannel
  workspace: WorkspaceModel
  referer: string
  stateExtras?: { capiIntegrationId: string }
  /** Runs once the nonce exists and before the URL is built, so a batch can bind its intent to it. */
  onNonce?: (nonce: string) => Promise<void>
}): Promise<string> {
  const { channel, workspace } = input
  const strategy: CapiOAuthStrategy = capiOAuthStrategies[channel]
  const t = await getTranslations("metaConversions.errors")
  const credential = await platformCredentialService.resolveForOwner({
    ownerId: await resolveOwnerForWorkspace(workspace),
    type: strategy.credentialType,
  })
  if (!credential) {
    throw new ChatbotXException(t("appNotConfigured"))
  }

  const redirectUrl = await buildProviderCallbackUrl(
    credential,
    strategy.callbackPath,
  )
  const stateParams = await withOAuthNonce(strategy.callbackPath, {
    workspaceId: workspace.id,
    referer: input.referer,
    flow: "metaCapi",
    capiChannel: channel,
    ...input.stateExtras,
  })
  await input.onNonce?.(stateParams.nonce)
  return strategy.generateAuthUrl({
    clientId: credential.config.clientId,
    version: credential.config.version,
    redirectUrl,
    stateParams,
  })
}

/**
 * Sends a workspace admin to the Facebook dialog that mints the dedicated
 * Conversions API token for one channel. The channel's own login is untouched:
 * the callback (`callback-meta-capi.ts`) stores the result separately.
 *
 * The OAuth `state` carries a single-use nonce that is also set as an httpOnly
 * cookie, so only the browser that pressed Connect can complete the round trip.
 */
export async function startMetaCapiOAuth(input: {
  channel: CapiOAuthChannel
  workspace: WorkspaceModel
  integrationId: string
}): Promise<never> {
  const { channel, workspace, integrationId } = input
  const t = await getTranslations("metaConversions.errors")

  await assertWorkspaceSuperAdmin(workspace.id)

  const integration = await findCapiIntegration(channel, {
    id: integrationId,
    workspaceId: workspace.id,
  })
  if (!integration) {
    throw new ChatbotXException(t(integrationNotFoundErrorKey[channel]))
  }
  if (!hasCapi(channel, integration)) {
    throw new ChatbotXException(t("instagramRequiresFacebook"))
  }

  return redirect(
    await buildCapiAuthorizeUrl({
      channel,
      workspace,
      referer: new URL(
        conversionsDestinationPath(
          workspace.id,
          metaDestinationKey({
            channel,
            inboxId: integration.inboxId,
            integrationId,
          }),
          { step: "connect" },
        ),
        await getOriginUrlFromHeader(),
      ).toString(),
      stateExtras: { capiIntegrationId: integrationId },
    }),
  )
}
