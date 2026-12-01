import {
  getEligibility,
  getSettings,
  onboardAgent,
  sendTestMessage,
  updateSettings,
} from "./apis/agent"
import {
  createConnector,
  createConnectorTool,
  deleteConnector,
  getConnector,
  listConnectors,
  listConnectorTools,
  runConnectorTool,
  upsertConnectorApiKey,
} from "./apis/connectors"
import {
  createFaq,
  createSkill,
  deleteBusinessInfo,
  deleteFaq,
  deleteSkill,
  getBusinessInfo,
  listFaqs,
  listSkills,
  putBusinessInfo,
  updateFaq,
  updateSkill,
} from "./apis/knowledge"

/**
 * Every provider call business logic needs, as one object. The builder and the
 * worker spread it into the business `MetaBusinessAgentGateway` (which this
 * package cannot import) next to their own `afterRolloutChanged`.
 */
export const metaBusinessAgentApi = {
  getEligibility,
  onboardAgent,
  getSettings,
  updateSettings,
  sendTestMessage,
  getBusinessInfo,
  putBusinessInfo,
  deleteBusinessInfo,
  listFaqs,
  createFaq,
  updateFaq,
  deleteFaq,
  listSkills,
  createSkill,
  updateSkill,
  deleteSkill,
  listConnectors,
  getConnector,
  createConnector,
  deleteConnector,
  upsertConnectorApiKey,
  listConnectorTools,
  createConnectorTool,
  runConnectorTool,
}
