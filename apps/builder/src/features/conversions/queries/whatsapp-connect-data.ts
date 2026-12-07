import {
  integrationWhatsappService,
  platformCredentialService,
  workspaceService,
} from "@chatbotx.io/business"
import { WHATSAPP_OAUTH_CALLBACK_PATH } from "@/features/integration-whatsapp/libs/embedded-signup"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { resolveProviderOriginForCredential } from "@/lib/provider-origin"
import type { WhatsappConnectData } from "../components/destination-connect-button"

/**
 * What the WhatsApp Embedded Signup popup needs and nothing more: the platform
 * app's public settings, the callback registered for it and which numbers are
 * coexistence ones. Nothing secret, and no integration rows are loaded.
 */
export async function getWhatsappConnectData(
  workspaceId: string,
): Promise<WhatsappConnectData> {
  const workspace = await workspaceService.findById({ id: workspaceId })
  const [credential, coexistIntegrationIds] = await Promise.all([
    resolveOwnerForWorkspace(workspace).then((ownerId) =>
      platformCredentialService.resolveForOwner({ ownerId, type: "whatsapp" }),
    ),
    integrationWhatsappService.listCoexistIds(workspaceId),
  ])
  const origin = await resolveProviderOriginForCredential(credential)

  return {
    settings: credential?.publicConfig ?? null,
    oauthCallbackUrl: new URL(WHATSAPP_OAUTH_CALLBACK_PATH, origin).toString(),
    coexistIntegrationIds,
  }
}
