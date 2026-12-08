export const BASE = "/v1/inboxes/{inboxId}/meta-business-agent"
export const tags = ["Integrations"]

/**
 * Declared here so the idempotency exemptions and the routes cannot drift apart.
 * A tool definition can hold a secret as a fixed header or body value, so the
 * tool write routes (and the test run) never have their answer stored for a replay.
 */
export const META_BUSINESS_AGENT_CONNECTOR_PATH = `${BASE}/connectors/{connectorId}`
export const META_BUSINESS_AGENT_TOOLS_PATH = `${META_BUSINESS_AGENT_CONNECTOR_PATH}/tools`
export const META_BUSINESS_AGENT_TOOL_PATH = `${META_BUSINESS_AGENT_TOOLS_PATH}/{toolId}`
export const META_BUSINESS_AGENT_TOOL_TEST_RUN_PATH = `${META_BUSINESS_AGENT_TOOL_PATH}/test-runs`

/** The inbox a public procedure acts on: the token's workspace and the input's inbox. */
export const refFrom = (
  context: { workspace: { id: string } },
  input: { inboxId: string },
) => ({ workspaceId: context.workspace.id, inboxId: input.inboxId })
