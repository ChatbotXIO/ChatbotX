import type {
  TOOL_CONVERSATION_FIELDS,
  USER_AUTH_INJECTION_LOCATIONS,
} from "@chatbotx.io/business/meta-business-agent/constants"
import type { z } from "zod"
import type {
  connectorLogsResource,
  connectorResource,
  createConnectorShape,
  listConnectorsResponse,
  setConnectorCredentialsShape,
} from "../schema/connectors"
import type { toolResource, toolTestResultResource } from "../schema/tools"

// Types of the connection/action dialogs, all inferred from the API schemas.

export type ConnectorResource = z.infer<typeof connectorResource>
export type ConnectorList = z.infer<typeof listConnectorsResponse>
export type ConnectorStatus = ConnectorResource["status"]
export type ConnectorAuthType = ConnectorResource["auth"]["type"]
export type ConnectorProtocol = ConnectorResource["protocol"]
export type ApiKeyLocation =
  ConnectorResource["auth"]["apiKeyFields"][number]["location"]
export type UserAuthInjectionLocation =
  (typeof USER_AUTH_INJECTION_LOCATIONS)[number]
export type ConnectorCredentials = z.infer<
  (typeof setConnectorCredentialsShape)["credentials"]
>
export type CreateConnectorAuth = z.infer<(typeof createConnectorShape)["auth"]>
export type ConnectorLogs = z.infer<typeof connectorLogsResource>

export type ToolResource = z.infer<typeof toolResource>
export type ToolRequest = ToolResource["request"]
export type ToolMethod = ToolRequest["method"]
export type ToolScalarParameter = ToolRequest["pathParameters"][string]
export type ToolParameterSource = ToolScalarParameter["source"]
export type ToolScalarType = ToolScalarParameter["type"]
export type ConversationField = (typeof TOOL_CONVERSATION_FIELDS)[number]
export type ToolTestResult = z.infer<typeof toolTestResultResource>
