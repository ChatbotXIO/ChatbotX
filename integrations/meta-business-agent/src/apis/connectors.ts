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
  type ConnectorCertificateInput,
  type ConnectorLogs,
  type ConnectorLogsQuery,
  type ConnectorTool,
  type CreateConnectorInput,
  type CreateConnectorToolInput,
  connectorListSchema,
  connectorLogsSchema,
  connectorSchema,
  connectorToolListSchema,
  connectorToolSchema,
  type OauthClientCredentialsInput,
  type ToolRun,
  toolRunSchema,
  type UpdateConnectorInput,
  type UpdateConnectorToolInput,
} from "../schemas"

const noContentSchema = z.undefined()
const CONNECTORS_PATH = "agent_connectors"

const connectorPath = (connectorId: string): string =>
  `${CONNECTORS_PATH}/${pathSegment(connectorId)}`

const toolsPath = (connectorId: string): string =>
  `${connectorPath(connectorId)}/tools`

const toolPath = (connectorId: string, toolId: string): string =>
  `${toolsPath(connectorId)}/${pathSegment(toolId)}`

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

/** PUT: sends the whole connector; the protocol cannot change. Credentials are separate actions. */
export const updateConnector = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
  input: UpdateConnectorInput,
): Promise<Connector> =>
  metaBusinessAgentClient.request(connectorSchema, {
    ...credentials,
    method: "put",
    path: connectorPath(connectorId),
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

/**
 * Replaces the whole OAuth client-credentials set. Meta returns
 * `auth_config: null` and reports `ACTIVE` even for a token URL that fails.
 */
export const upsertConnectorOAuth = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
  oauthConfig: OauthClientCredentialsInput,
): Promise<Connector> =>
  metaBusinessAgentClient.request(connectorSchema, {
    ...credentials,
    method: "post",
    path: `${connectorPath(connectorId)}/upsertOAuth`,
    json: { oauth_config: oauthConfig },
  })

/** mTLS client certificate; the private key is accepted and never returned. */
export const upsertConnectorCertificate = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
  certificate: ConnectorCertificateInput,
): Promise<Connector> =>
  metaBusinessAgentClient.request(connectorSchema, {
    ...credentials,
    method: "post",
    path: `${connectorPath(connectorId)}/upsertCertificate`,
    json: certificate,
  })

/**
 * MCP only. A failed discovery is still HTTP 200 with `mcp_tool_sync.status`
 * `ERROR`, keeping the previous tools.
 */
export const refreshConnectorMcpTools = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
): Promise<Connector> =>
  metaBusinessAgentClient.request(connectorSchema, {
    ...credentials,
    method: "post",
    path: `${connectorPath(connectorId)}/refreshMCPTools`,
  })

/** Errors from the third-party system only, at most 7 days back. */
export const getConnectorLogs = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
  query: ConnectorLogsQuery = {},
): Promise<ConnectorLogs> =>
  metaBusinessAgentClient.request(connectorLogsSchema, {
    ...credentials,
    method: "get",
    path: `${connectorPath(connectorId)}/logs`,
    searchParams: { ...query },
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

export const getConnectorTool = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
  toolId: string,
): Promise<ConnectorTool> =>
  metaBusinessAgentClient.request(connectorToolSchema, {
    ...credentials,
    method: "get",
    path: toolPath(connectorId, toolId),
  })

export const updateConnectorTool = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
  toolId: string,
  input: UpdateConnectorToolInput,
): Promise<ConnectorTool> =>
  metaBusinessAgentClient.request(connectorToolSchema, {
    ...credentials,
    method: "put",
    path: toolPath(connectorId, toolId),
    json: input,
  })

/** A second delete is a 404 (`notFound`). */
export const deleteConnectorTool = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
  toolId: string,
): Promise<void> =>
  metaBusinessAgentClient.request(noContentSchema, {
    ...credentials,
    method: "delete",
    path: toolPath(connectorId, toolId),
  })

/**
 * `input` is sent JSON-encoded as a string, as the reference requires. Meta
 * does not validate it, and the outer `status` is always `success`: read the
 * result with `parseToolRunOutput`.
 */
export const runConnectorTool = async (
  credentials: MetaBusinessAgentCredentials,
  connectorId: string,
  toolId: string,
  input: Record<string, unknown> = {},
): Promise<ToolRun> =>
  metaBusinessAgentClient.request(toolRunSchema, {
    ...credentials,
    method: "post",
    path: `${toolPath(connectorId, toolId)}/run`,
    json: { input: JSON.stringify(input) },
    timeoutMs: RUN_TOOL_TIMEOUT_MS,
  })
