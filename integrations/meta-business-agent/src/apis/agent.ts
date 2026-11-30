import { AGENT_TEST_TIMEOUT_MS } from "../constants"
import {
  type MetaBusinessAgentCredentials,
  metaBusinessAgentClient,
} from "../lib/http-client"
import {
  type AgentSettings,
  type AgentSettingsPatch,
  agentSettingsListSchema,
  agentSettingsSchema,
  type Eligibility,
  eligibilitySchema,
  type Onboarding,
  onboardingSchema,
  type TestReply,
  testReplySchema,
} from "../schemas"

export const getEligibility = (
  credentials: MetaBusinessAgentCredentials,
): Promise<Eligibility> =>
  metaBusinessAgentClient.request(eligibilitySchema, {
    ...credentials,
    method: "get",
    path: "agent_eligibility",
  })

/** Idempotent: an entity that already has an agent gets the same `agent_id`. */
export const onboardAgent = (
  credentials: MetaBusinessAgentCredentials,
): Promise<Onboarding> =>
  metaBusinessAgentClient.request(onboardingSchema, {
    ...credentials,
    method: "post",
    path: "agent_onboarding",
    json: {},
  })

/** Empty array means no agent has been set up for this entity. */
export const getSettings = (
  credentials: MetaBusinessAgentCredentials,
): Promise<AgentSettings[]> =>
  metaBusinessAgentClient.request(agentSettingsListSchema, {
    ...credentials,
    method: "get",
    path: "agent_config/settings",
  })

export const updateSettings = (
  credentials: MetaBusinessAgentCredentials,
  patch: AgentSettingsPatch,
): Promise<AgentSettings> =>
  metaBusinessAgentClient.request(agentSettingsSchema, {
    ...credentials,
    method: "put",
    path: "agent_config/settings",
    json: patch,
  })

export type SendTestMessageInput = {
  message: string
  /** Pass the previous reply's id to continue the same test conversation. */
  conversationId?: string
}

export const sendTestMessage = (
  credentials: MetaBusinessAgentCredentials,
  { message, conversationId }: SendTestMessageInput,
): Promise<TestReply> =>
  metaBusinessAgentClient.request(testReplySchema, {
    ...credentials,
    method: "post",
    path: "agent_test",
    timeoutMs: AGENT_TEST_TIMEOUT_MS,
    json: {
      user_msg: message,
      ...(conversationId ? { conversation_id: conversationId } : {}),
    },
  })
