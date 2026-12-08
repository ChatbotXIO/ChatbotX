/**
 * Stand-ins for the Meta gateway and Meta's answers, shared by the Meta
 * Business Agent service tests. Meta fixtures are redacted: ids are labels.
 */
import {
  type AgentSettings,
  type Connector,
  type ConnectorTool,
  type Faq,
  type MetaBusinessAgentErrorCode,
  MetaBusinessAgentException,
  parseToolRunOutput,
  type Skill,
} from "@chatbotx.io/integration-meta-business-agent"
import { type Mock, vi } from "vitest"
import type { MetaBusinessAgentGateway } from "../../src/meta-business-agent/gateway"
import type { MetaBusinessAgentTarget } from "../../src/meta-business-agent/target"

export type FakeMetaGateway = {
  [TKey in keyof MetaBusinessAgentGateway]: Mock<MetaBusinessAgentGateway[TKey]>
}

export const createFakeGateway = (): FakeMetaGateway => ({
  getEligibility: vi.fn(),
  onboardAgent: vi.fn(),
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  sendTestMessage: vi.fn(),
  getBusinessInfo: vi.fn(),
  putBusinessInfo: vi.fn(),
  deleteBusinessInfo: vi.fn(),
  listFaqs: vi.fn(),
  createFaq: vi.fn(),
  updateFaq: vi.fn(),
  deleteFaq: vi.fn(),
  listSkills: vi.fn(),
  createSkill: vi.fn(),
  updateSkill: vi.fn(),
  deleteSkill: vi.fn(),
  listConnectors: vi.fn(),
  getConnector: vi.fn(),
  createConnector: vi.fn(),
  deleteConnector: vi.fn(),
  upsertConnectorApiKey: vi.fn(),
  listConnectorTools: vi.fn(),
  createConnectorTool: vi.fn(),
  runConnectorTool: vi.fn(),
  updateConnector: vi.fn(),
  upsertConnectorOAuth: vi.fn(),
  upsertConnectorCertificate: vi.fn(),
  refreshConnectorMcpTools: vi.fn(),
  getConnectorLogs: vi.fn(),
  getConnectorTool: vi.fn(),
  updateConnectorTool: vi.fn(),
  deleteConnectorTool: vi.fn(),
  parseToolRunOutput: vi.fn(parseToolRunOutput),
  listAllowlist: vi.fn(),
  addAllowlistEntry: vi.fn(),
  deleteAllowlistEntry: vi.fn(),
  getBudgets: vi.fn(),
  setBudgets: vi.fn(),
  listConversationTurns: vi.fn(),
  listWebsites: vi.fn(),
  createWebsite: vi.fn(),
  updateWebsite: vi.fn(),
  deleteWebsite: vi.fn(),
  listFiles: vi.fn(),
  deleteFile: vi.fn(),
  findBudgetOwner: vi.fn(),
  afterRolloutChanged: vi.fn(),
})

/** Every Meta call a fake gateway received, in any method. */
export const countGatewayCalls = (gateway: FakeMetaGateway): number =>
  Object.values(gateway).reduce((sum, fn) => sum + fn.mock.calls.length, 0)

export const WORKSPACE_ID = "ws-1"
export const INBOX_ID = "inbox-1"

export const TARGET: MetaBusinessAgentTarget = {
  channel: "whatsapp",
  inboxId: INBOX_ID,
  integrationId: "iw-1",
  entityId: "phone-number-1",
  accessToken: "channel-token",
  accountId: "waba-1",
  budgetOwner: null,
}

export const metaFailure = (
  code: MetaBusinessAgentErrorCode,
  options: {
    httpStatusCode?: number
    detail?: string
    retryAfterSeconds?: number
    outcomeUnknown?: boolean
  } = {},
): MetaBusinessAgentException =>
  new MetaBusinessAgentException(
    {
      httpStatusCode: options.httpStatusCode ?? 400,
      detail: options.detail,
      retryAfterSeconds: options.retryAfterSeconds,
      fbtraceId: "trace-1",
    },
    { code, outcomeUnknown: options.outcomeUnknown ?? false },
  )

/** A write whose answer never arrived: it may or may not have been applied. */
export const unknownOutcome = (): MetaBusinessAgentException =>
  metaFailure("unavailable", { httpStatusCode: 504, outcomeUnknown: true })

export const settings = (
  overrides: Partial<AgentSettings> = {},
): AgentSettings => ({
  agent_id: "agent-1",
  channel: "whatsapp",
  rollout: { enabled: true },
  ai_audience: "EVERYONE",
  ...overrides,
})

export const metaFaq = (overrides: Partial<Faq> = {}): Faq => ({
  id: "faq-1",
  question: "When do you open?",
  answer: "At nine.",
  ...overrides,
})

export const metaSkill = (overrides: Partial<Skill> = {}): Skill => ({
  id: "skill-1",
  skill: "Ask for the order number first.",
  channel: "whatsapp",
  title: "order-help",
  description: "When the customer asks about an order",
  status: "active",
  ...overrides,
})

export const metaConnector = (
  overrides: Partial<Connector> = {},
): Connector => ({
  id: "remote-1",
  name: "store_catalog",
  description: "d",
  base_url: "https://app.example.com",
  auth_type: "API_KEY",
  connection_status: { status: "ACTIVE", error_message: null },
  auth_config: {
    api_key: {
      headers: [
        { field_name: "Authorization", value: "********", prefix: "Bearer " },
      ],
    },
  },
  ...overrides,
})

export const metaTool = (
  name: string,
  overrides: Partial<ConnectorTool> = {},
): ConnectorTool => ({
  id: `tool-${name}`,
  name,
  description: "d",
  request_definition: { method: "GET", path: `/path/${name}` },
  user_auth_required: false,
  ...overrides,
})
