import {
  type FetchRoutingRoles,
  integrationWhatsappService,
  type MetaBusinessAgentRequest,
  type RoutingRefreshPorts,
} from "@chatbotx.io/business"
import { getRoutingRoles } from "@chatbotx.io/integration-whatsapp/api/routing-roles"
import { enqueueMetaRoutingRefresh } from "@chatbotx.io/worker-config"
import { metaBusinessAgentGateway } from "../lib/meta-business-agent-gateway"

type RoutingRefreshRef = Pick<
  MetaBusinessAgentRequest,
  "workspaceId" | "inboxId"
>

/** The request shape business functions take, for a job (the worker's gateway, no UI hooks). */
export const metaBusinessAgentWorkerRequest = (
  ref: RoutingRefreshRef,
): MetaBusinessAgentRequest => ({
  workspaceId: ref.workspaceId,
  inboxId: ref.inboxId,
  gateway: metaBusinessAgentGateway,
})

const fetchWhatsappRoutingRoles: FetchRoutingRoles = ({
  accessToken,
  version,
  phoneNumberId,
}) =>
  getRoutingRoles({ auth: { tokens: { accessToken }, version }, phoneNumberId })

/**
 * Re-reads the roles a WhatsApp number holds from Meta and stores them (the
 * `getRoutingRoles` call is bounded by the client's own timeout, and the gate in
 * business bounds the whole inline refresh at 10 s). The stock sync records a
 * failure (`lastSyncFailedAt`) itself, which is what makes the stored answer
 * "not fresh" for the next take decision. Meta's agent covers WhatsApp only
 * (`META_BUSINESS_AGENT_CHANNEL_POLICIES`): a second channel adds its own refresh
 * and a lookup by the inbox's channel here.
 */
export const refreshWhatsappRoutingRoles = async (
  ref: RoutingRefreshRef,
): Promise<void> => {
  const integration =
    await integrationWhatsappService.findByInboxIdForWorkspaceOrNull(ref)
  if (!integration) {
    return
  }
  await integrationWhatsappService.syncRoutingRoles({
    id: integration.id,
    workspaceId: ref.workspaceId,
    fetchRoutingRoles: fetchWhatsappRoutingRoles,
  })
}

/**
 * The ports automatic take-back needs from the channel side. The gate (and its
 * 10 s bound) lives in business; the queued refresh is the deduped default-queue
 * job (`enqueueMetaRoutingRefresh`).
 */
export const routingRefreshPorts: RoutingRefreshPorts = {
  refreshRoutingRoles: refreshWhatsappRoutingRoles,
  queueRoutingRefresh: (ref) => enqueueMetaRoutingRefresh(ref),
}
