import type {
  MetaBusinessAgentGateway,
  MetaBusinessAgentTarget,
} from "@chatbotx.io/business"
import { metaBusinessAgentApi } from "@chatbotx.io/integration-meta-business-agent"
import { syncWhatsappRoutingRoles } from "@/features/integration-whatsapp/lib/routing-roles"

type AfterRolloutChanged = {
  [TChannel in MetaBusinessAgentTarget["channel"]]: (
    workspaceId: string,
    target: Extract<MetaBusinessAgentTarget, { channel: TChannel }>,
  ) => Promise<void>
}

/** Channel-side bookkeeping after the rollout switch changed: WhatsApp re-reads its routing roles. */
const AFTER_ROLLOUT_CHANGED: AfterRolloutChanged = {
  whatsapp: async (workspaceId, target) => {
    await syncWhatsappRoutingRoles({
      workspaceId,
      integrationWhatsappId: target.integrationId,
    })
  },
}

/**
 * Binds the provider package to the business service's gateway type, so
 * `@chatbotx.io/business` never imports the vendor runtime (the same split as
 * `FetchRoutingRoles`). The workspace id is needed only by the post-rollout
 * channel sync, which the target does not carry.
 */
export const createMetaBusinessAgentGateway = (input: {
  workspaceId: string
}): MetaBusinessAgentGateway => ({
  ...metaBusinessAgentApi,
  afterRolloutChanged: (target) =>
    AFTER_ROLLOUT_CHANGED[target.channel](input.workspaceId, target),
})
