import type { WhatsappAuthValue } from "../../integration-whatsapp/auth-schema"
import { integrationWhatsappService } from "../../integration-whatsapp/service"
import type { MetaBusinessAgentAdapter } from "./types"

/**
 * The number behind the inbox and its own token (BISU from Embedded Signup, or
 * the token pasted for a manual connection). There is no fallback to another
 * token: a 401/403 means "reconnect WhatsApp".
 */
export const whatsappMetaBusinessAgentAdapter: MetaBusinessAgentAdapter<"whatsapp"> =
  {
    async resolveTarget(ref) {
      const integration =
        await integrationWhatsappService.findByInboxIdForWorkspaceOrNull(ref)
      if (!integration) {
        return null
      }
      const auth = integration.auth as WhatsappAuthValue
      return {
        channel: "whatsapp",
        inboxId: ref.inboxId,
        integrationId: integration.id,
        entityId: integration.phoneNumberId,
        accessToken: auth.tokens.accessToken,
      }
    },
  }
