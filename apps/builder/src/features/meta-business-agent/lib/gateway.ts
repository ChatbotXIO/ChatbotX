import type {
  MetaBusinessAgentGateway,
  MetaBusinessAgentTarget,
} from "@chatbotx.io/business"
import { metaBusinessAgentApi } from "@chatbotx.io/integration-meta-business-agent"
import { findWaba } from "@chatbotx.io/integration-whatsapp/api/waba"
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
 * The business portfolio that owns a WhatsApp account (WABA), for the usage
 * limits: Meta bills the agent to it, and the channel row often does not name it.
 */
const findWhatsappBudgetOwner: MetaBusinessAgentGateway["findBudgetOwner"] =
  async ({ accessToken, accountId }) => {
    const waba = await findWaba({
      wabaId: accountId,
      accessToken,
      fields: "owner_business_info",
    })
    const owner = waba.owner_business_info
    return owner?.id
      ? { portfolioId: owner.id, portfolioName: owner.name ?? null }
      : null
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
  findBudgetOwner: findWhatsappBudgetOwner,
  afterRolloutChanged: (target) =>
    AFTER_ROLLOUT_CHANGED[target.channel](input.workspaceId, target),
})
