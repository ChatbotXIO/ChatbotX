import type {
  AgentSettings,
  AgentSettingsPatch,
  AllowlistEntry,
  AllowlistInput,
  ApiKeyConfig,
  BudgetInput,
  BudgetsResponse,
  BusinessInfo,
  BusinessInfoInput,
  Connector,
  ConnectorCertificateInput,
  ConnectorLogs,
  ConnectorLogsQuery,
  ConnectorTool,
  ConversationTurns,
  ConversationTurnsQuery,
  CreateConnectorInput,
  CreateConnectorToolInput,
  Eligibility,
  Faq,
  FaqInput,
  KnowledgeFile,
  MetaBusinessAgentCredentials,
  OauthClientCredentialsInput,
  Onboarding,
  SendTestMessageInput,
  Skill,
  SkillInput,
  TestReply,
  ToolRun,
  ToolRunOutcome,
  UpdateConnectorInput,
  UpdateConnectorToolInput,
  Website,
  WebsiteInput,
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

  updateConnector: (
    credentials: MetaBusinessAgentCredentials,
    connectorId: string,
    input: UpdateConnectorInput,
  ) => Promise<Connector>
  upsertConnectorOAuth: (
    credentials: MetaBusinessAgentCredentials,
    connectorId: string,
    oauthConfig: OauthClientCredentialsInput,
  ) => Promise<Connector>
  upsertConnectorCertificate: (
    credentials: MetaBusinessAgentCredentials,
    connectorId: string,
    certificate: ConnectorCertificateInput,
  ) => Promise<Connector>
  refreshConnectorMcpTools: WithCredentialsAndInput<string, Connector>
  getConnectorLogs: (
    credentials: MetaBusinessAgentCredentials,
    connectorId: string,
    query?: ConnectorLogsQuery,
  ) => Promise<ConnectorLogs>
  getConnectorTool: (
    credentials: MetaBusinessAgentCredentials,
    connectorId: string,
    toolId: string,
  ) => Promise<ConnectorTool>
  updateConnectorTool: (
    credentials: MetaBusinessAgentCredentials,
    connectorId: string,
    toolId: string,
    input: UpdateConnectorToolInput,
  ) => Promise<ConnectorTool>
  deleteConnectorTool: (
    credentials: MetaBusinessAgentCredentials,
    connectorId: string,
    toolId: string,
  ) => Promise<void>
  /** Pure: reads a run's inner envelope without importing vendor runtime. */
  parseToolRunOutput: (run: ToolRun) => ToolRunOutcome | null

  listAllowlist: WithCredentials<AllowlistEntry[]>
  addAllowlistEntry: WithCredentialsAndInput<AllowlistInput, AllowlistEntry>
  deleteAllowlistEntry: WithCredentialsAndInput<string, void>

  /** Budgets belong to the portfolio: `entityId` of the credentials is the portfolio id. */
  getBudgets: WithCredentials<BudgetsResponse>
  setBudgets: WithCredentialsAndInput<BudgetInput[], BudgetsResponse>

  listConversationTurns: WithCredentialsAndInput<
    ConversationTurnsQuery,
    ConversationTurns
  >

  listWebsites: WithCredentials<Website[]>
  createWebsite: WithCredentialsAndInput<WebsiteInput, Website>
  updateWebsite: (
    credentials: MetaBusinessAgentCredentials,
    websiteId: string,
    input: WebsiteInput,
  ) => Promise<Website>
  deleteWebsite: WithCredentialsAndInput<string, void>

  listFiles: WithCredentials<KnowledgeFile[]>
  deleteFile: WithCredentialsAndInput<string, void>

  /**
   * The business portfolio that owns a channel account (a WhatsApp WABA), `null`
   * when Meta names none. A channel-side read business must not import.
   */
  findBudgetOwner: (input: {
    accessToken: string
    accountId: string
  }) => Promise<{ portfolioId: string; portfolioName: string | null } | null>

  /**
   * Runs after the rollout switch changed, for channel-side bookkeeping that
   * business must not import (WhatsApp re-reads its routing roles). A failure is
   * logged by the caller and never fails the rollout.
   */
  afterRolloutChanged: (target: MetaBusinessAgentTarget) => Promise<void>
}
