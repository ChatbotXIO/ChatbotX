import type { MetaBusinessAgentGateway } from "@chatbotx.io/business"
import { metaBusinessAgentApi } from "@chatbotx.io/integration-meta-business-agent"

/**
 * Binds the provider package to the business service's gateway type for jobs
 * (`@chatbotx.io/business` never imports the vendor runtime). The worker never
 * changes the rollout switch, so the post-rollout channel sync is a refusal,
 * not a silent no-op: calling it here is a bug.
 */
export const metaBusinessAgentGateway: MetaBusinessAgentGateway = {
  ...metaBusinessAgentApi,
  afterRolloutChanged: () =>
    Promise.reject(
      new Error("The worker does not change the Meta Business Agent rollout"),
    ),
}
