import type {
  AgentSettings,
  AgentSettingsPatch,
  ApiKeyConfig,
  BusinessInfo,
  BusinessInfoInput,
  Connector,
  ConnectorTool,
  CreateConnectorInput,
  CreateConnectorToolInput,
  Eligibility,
  Faq,
  FaqInput,
  MetaBusinessAgentCredentials,
  Onboarding,
  SendTestMessageInput,
  Skill,
  SkillInput,
  TestReply,
  ToolRun,
} from "@chatbotx.io/integration-meta-business-agent"
import type { MetaBusinessAgentTarget } from "./target"

type WithCredentials<TResult> = (
  credentials: MetaBusinessAgentCredentials,
) => Promise<TResult>

type WithCredentialsAndInput<TInput, TResult> = (
  credentials: MetaBusinessAgentCredentials,
  input: TInput,
) => Promise<TResult>

/**
 * Everything business logic needs from Meta, as injected functions: the same
 * signatures as the `@chatbotx.io/integration-meta-business-agent` apis (only
 * its types are imported here, so no vendor runtime reaches business or the
 * Edge bundle). The builder and the worker pass the real implementation, the
 * same split as `FetchRoutingRoles`.
 */
export type MetaBusinessAgentGateway = {
  getEligibility: WithCredentials<Eligibility>
  onboardAgent: WithCredentials<Onboarding>
  getSettings: WithCredentials<AgentSettings[]>
  updateSettings: WithCredentialsAndInput<AgentSettingsPatch, AgentSettings>
  sendTestMessage: WithCredentialsAndInput<SendTestMessageInput, TestReply>

  getBusinessInfo: WithCredentials<BusinessInfo>
  putBusinessInfo: WithCredentialsAndInput<BusinessInfoInput, BusinessInfo>
  deleteBusinessInfo: WithCredentials<void>
  listFaqs: WithCredentials<Faq[]>
  createFaq: WithCredentialsAndInput<FaqInput, Faq>
  updateFaq: (
    credentials: MetaBusinessAgentCredentials,
    faqId: string,
    input: FaqInput,
  ) => Promise<Faq>
  deleteFaq: WithCredentialsAndInput<string, void>
  listSkills: WithCredentials<Skill[]>
  createSkill: WithCredentialsAndInput<Required<SkillInput>, Skill>
  updateSkill: (
    credentials: MetaBusinessAgentCredentials,
    skillId: string,
    input: SkillInput,
  ) => Promise<Skill>
  deleteSkill: WithCredentialsAndInput<string, void>

  listConnectors: WithCredentials<Connector[]>
  getConnector: WithCredentialsAndInput<string, Connector>
  createConnector: WithCredentialsAndInput<CreateConnectorInput, Connector>
  deleteConnector: WithCredentialsAndInput<string, void>
  upsertConnectorApiKey: (
    credentials: MetaBusinessAgentCredentials,
    connectorId: string,
    apiKeyConfig: ApiKeyConfig,
  ) => Promise<Connector>
  listConnectorTools: WithCredentialsAndInput<string, ConnectorTool[]>
  createConnectorTool: (
    credentials: MetaBusinessAgentCredentials,
    connectorId: string,
    input: CreateConnectorToolInput,
  ) => Promise<ConnectorTool>
  runConnectorTool: (
    credentials: MetaBusinessAgentCredentials,
    connectorId: string,
    toolId: string,
    input?: Record<string, unknown>,
  ) => Promise<ToolRun>

  /**
   * Runs after the rollout switch changed, for channel-side bookkeeping that
   * business must not import (WhatsApp re-reads its routing roles). A failure is
   * logged by the caller and never fails the rollout.
   */
  afterRolloutChanged: (target: MetaBusinessAgentTarget) => Promise<void>
}
