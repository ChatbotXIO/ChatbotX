import { z } from "zod"
import { RUN_TOOL_TIMEOUT_MS } from "../constants"
import {
  type MetaBusinessAgentCredentials,
  metaBusinessAgentClient,
} from "../lib/http-client"
import { pathSegment } from "../lib/path-segment"
import {
  type ApiKeyConfig,
  type Connector,
  type ConnectorTool,
  type CreateConnectorInput,
  type CreateConnectorToolInput,
  connectorListSchema,
  connectorSchema,
  connectorToolListSchema,
  connectorToolSchema,
  type ToolRun,
  toolRunSchema,
} from "../schemas"

const noContentSchema = z.undefined()
const CONNECTORS_PATH = "agent_connectors"

const connectorPath = (connectorId: string): string =>
  `${CONNECTORS_PATH}/${pathSegment(connectorId)}`

const toolsPath = (connectorId: string): string =>
  `${connectorPath(connectorId)}/tools`

/** Fails with `notOnboarded` until the entity has an agent. */
export const listConnectors = (
  credentials: MetaBusinessAgentCredentials,
): Promise<Connector[]> =>
  metaBusinessAgentClient.request(connectorListSchema, {
    ...credentials,
    method: "get",
    path: CONNECTORS_PATH,
  })

export const getConnector = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
): Promise<Connector> =>
  metaBusinessAgentClient.request(connectorSchema, {
    ...credentials,
    method: "get",
    path: connectorPath(connectorId),
  })

/** A duplicate name fails with `alreadyExists`. */
export const createConnector = (
  credentials: MetaBusinessAgentCredentials,
  input: CreateConnectorInput,
): Promise<Connector> =>
  metaBusinessAgentClient.request(connectorSchema, {
    ...credentials,
    method: "post",
    path: CONNECTORS_PATH,
    json: input,
  })

export const deleteConnector = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
): Promise<void> =>
  metaBusinessAgentClient.request(noContentSchema, {
    ...credentials,
    method: "delete",
    path: connectorPath(connectorId),
  })

/** Takes effect immediately; the stored value is returned masked. */
export const upsertConnectorApiKey = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
  apiKeyConfig: ApiKeyConfig,
): Promise<Connector> =>
  metaBusinessAgentClient.request(connectorSchema, {
    ...credentials,
    method: "post",
    path: `${connectorPath(connectorId)}/upsertApiKey`,
    json: { api_key_config: apiKeyConfig },
  })

export const listConnectorTools = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
): Promise<ConnectorTool[]> =>
  metaBusinessAgentClient.request(connectorToolListSchema, {
    ...credentials,
    method: "get",
    path: toolsPath(connectorId),
  })

export const createConnectorTool = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
  input: CreateConnectorToolInput,
): Promise<ConnectorTool> =>
  metaBusinessAgentClient.request(connectorToolSchema, {
    ...credentials,
    method: "post",
    path: toolsPath(connectorId),
    json: input,
  })

/** `input` is sent JSON-encoded as a string, as the reference requires. */
export const runConnectorTool = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
  toolId: string,
  input: Record<string, unknown> = {},
): Promise<ToolRun> =>
  metaBusinessAgentClient.request(toolRunSchema, {
    ...credentials,
    method: "post",
    path: `${toolsPath(connectorId)}/${pathSegment(toolId)}/run`,
    json: { input: JSON.stringify(input) },
    timeoutMs: RUN_TOOL_TIMEOUT_MS,
  })
