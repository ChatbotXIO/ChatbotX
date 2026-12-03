import { resolveThreadTakePermission } from "@chatbotx.io/database/partials"
import { normalizePhoneToE164 } from "../../contact/phone"
import type { WhatsappAuthValue } from "../../integration-whatsapp/auth-schema"
import { integrationWhatsappService } from "../../integration-whatsapp/service"
import type { ConsumerIdentities } from "../target"
import type { MetaBusinessAgentAdapter, TakeCapabilityState } from "./types"

const toDateOrNull = (value: string | undefined): Date | null =>
  value ? new Date(value) : null

const LEADING_PLUS = /^\+/

/** A WhatsApp contact keyed by its BSUID has no phone: `sourceId` is the BSUID itself. */
const phoneFromSourceId = (
  sourceId: string,
  sourceUserId: string | null,
): string | null =>
  sourceUserId !== null && sourceId === sourceUserId
    ? null
    : normalizePhoneToE164(`+${sourceId.replace(LEADING_PLUS, "")}`, null)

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
      const accessToken = auth.tokens.accessToken
      // Real rows often have an empty `businessId`: the portfolio is then looked up from the WABA.
      const portfolioId = integration.businessId.trim()
      return {
        channel: "whatsapp",
        inboxId: ref.inboxId,
        integrationId: integration.id,
        entityId: integration.phoneNumberId,
        accessToken,
        accountId: integration.wabaId,
        budgetOwner: portfolioId
          ? { portfolioId, portfolioName: null, accessToken }
          : null,
      }
    },

    resolveConsumerIdentities(identity): ConsumerIdentities {
      return {
        phoneE164: phoneFromSourceId(identity.sourceId, identity.sourceUserId),
        bsuid: identity.sourceUserId,
        igUsername: null,
      }
    },

    async readTakeCapability(ref): Promise<TakeCapabilityState | null> {
      const state =
        await integrationWhatsappService.findAutoTakeStateByInbox(ref)
      if (!state) {
        return null
      }
      const snapshot = state.routingRoles
      return {
        checkedAt: toDateOrNull(snapshot?.checkedAt),
        lastSyncFailedAt: toDateOrNull(snapshot?.lastSyncFailedAt),
        canTake: resolveThreadTakePermission(snapshot) === "allowed",
        heldRoles: snapshot?.roles ?? [],
        isStandbyGranted: snapshot?.isStandby ?? false,
        suspendedAt: state.autoTakeSuspendedAt,
      }
    },

    markRoutingSyncFailed: (ref) =>
      integrationWhatsappService.markRoutingSyncFailedByInbox(ref),

    suspendAutoTake: (ref) =>
      integrationWhatsappService.suspendAutoTakeByInbox(ref),
  }
