import {
  platformCredentialService,
  workspaceService,
} from "@chatbotx.io/business"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import type { WhatsappConnectData } from "../components/destination-connect-button"

/**
 * What the WhatsApp CAPI connect button needs and nothing more: the platform
 * app's public settings. Nothing secret, and no integration rows are loaded.
 */
export async function getWhatsappConnectData(
  workspaceId: string,
): Promise<WhatsappConnectData> {
  const workspace = await workspaceService.findById({ id: workspaceId })
  const ownerId = await resolveOwnerForWorkspace(workspace)
  const credential = await platformCredentialService.resolveForOwner({
    ownerId,
    type: "whatsapp",
  })
  return { settings: credential?.publicConfig ?? null }
}
