import { z } from "zod"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnMetaBusinessAgentConnectors,
  possibleErrorsOnMetaBusinessAgentRead,
} from "@/lib/orpc/orpc-error-helper"
import { requireFullAccessToken } from "@/middlewares/workspace-token-auth"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { metaBusinessAgentOperations as operations } from "../lib/operations"
import { setRetryAfterOnError } from "../lib/set-retry-after"
import { inboxIdShape, metaBusinessAgentInboxRequest } from "../schema/agent"
import {
  connectorIdShape,
  connectorLogsResource,
  connectorLogsShape,
  connectorResource,
  createConnectorShape,
  hasConnectorChange,
  listConnectorsResponse,
  refreshConnectorToolsResource,
  setConnectorCertificateShape,
  setConnectorCredentialsShape,
  updateConnectorShape,
} from "../schema/connectors"
import { CHANGE_REQUIRED_MESSAGE } from "../schema/knowledge"
import {
  createToolShape,
  hasToolChange,
  listToolsResponse,
  runToolTestShape,
  toolIdShape,
  toolResource,
  toolTestResultResource,
  updateToolShape,
} from "../schema/tools"
import {
  BASE,
  META_BUSINESS_AGENT_CONNECTOR_PATH,
  META_BUSINESS_AGENT_TOOL_PATH,
  META_BUSINESS_AGENT_TOOL_TEST_RUN_PATH,
  META_BUSINESS_AGENT_TOOLS_PATH,
  refFrom,
  tags,
} from "./public-base"

// See `public.ts` for the scope and trial-expired rules.
const api =
  workspaceTokenAuthAPIForScope("integrations").use(setRetryAfterOnError)

// Connector logs, tool definitions (a fixed value can be a secret) and tool
// test-run output can hold customer data or tokens
// (the diagnostic data policy): a `read_only` token is refused even on a GET,
// and nothing here is cached, replayed for an idempotency key, or logged.
const diagnosticApi = api.use(requireFullAccessToken)

const CONNECTOR = META_BUSINESS_AGENT_CONNECTOR_PATH
const TOOL = META_BUSINESS_AGENT_TOOL_PATH

const connectorPath = z.object({ ...inboxIdShape, ...connectorIdShape })
const toolPath = z.object({
  ...inboxIdShape,
  ...connectorIdShape,
  ...toolIdShape,
})

export const metaBusinessAgentConnectorsPublicRouter = {
  listConnectors: api
    .route({
      method: "GET",
      path: `${BASE}/connectors`,
      summary: "List Meta AI agent connections",
      description:
        "Lists the outside services the agent can call (custom connections, not the store connection this platform manages for products). Secrets are write-only and never returned: an API key shows only its field name and prefix. Each has an `id` for the other connection operations.",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(listConnectorsResponse)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(async ({ context, input }) => ({
      connectors: await operations.listConnectors(refFrom(context, input)),
    })),

  getConnector: api
    .route({
      method: "GET",
      path: CONNECTOR,
      summary: "Get Meta AI agent connection",
      description:
        "Returns one connection: its address, protocol, sign-in type, certificate, `status` and, for an MCP server, the tool sync. The store connection is flagged as managed and cannot be changed here.",
      tags,
    })
    .input(connectorPath)
    .output(connectorResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(({ context, input }) =>
      operations.getConnector(refFrom(context, input), input.connectorId),
    ),

  createConnector: api
    .route({
      method: "POST",
      path: `${BASE}/connectors`,
      summary: "Create Meta AI agent connection",
      description:
        "Connects an outside service the agent can call: an HTTP service whose tools you describe, or an MCP server whose tools Meta discovers. Its address must be public https. Any key or client secret in `auth` is sent to Meta and never returned. Safe to repeat: a connection with the same name and settings is returned; the same name with other settings is `metaBusinessAgentNameTaken`.",
      tags,
      successStatus: 201,
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
    })
    .input(z.object({ ...inboxIdShape, ...createConnectorShape }))
    .output(connectorResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .handler(({ context, input }) => {
      const { inboxId, ...connector } = input
      return operations.createConnector(
        refFrom(context, { inboxId }),
        connector,
      )
    }),

  updateConnector: api
    .route({
      method: "PATCH",
      path: CONNECTOR,
      summary: "Update Meta AI agent connection",
      description:
        "Changes the description, address, customer sign-in placement or certificate flag you send and keeps the rest. The name and protocol are fixed; credentials have their own operation and are never touched here. The store connection cannot be changed.",
      tags,
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
    })
    .input(
      connectorPath
        .extend(updateConnectorShape)
        .refine(hasConnectorChange, { message: CHANGE_REQUIRED_MESSAGE }),
    )
    .output(connectorResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .handler(({ context, input }) => {
      const { inboxId, connectorId, ...patch } = input
      return operations.updateConnector(
        refFrom(context, { inboxId }),
        connectorId,
        patch,
      )
    }),

  removeConnector: api
    .route({
      method: "DELETE",
      path: CONNECTOR,
      summary: "Remove Meta AI agent connection",
      description:
        "Removes a connection and its tools, so the agent stops calling the service. Removing one that is already gone succeeds. The store connection cannot be removed here. Allowed on a trial-expired workspace.",
      tags,
      successStatus: 204,
    })
    .input(connectorPath)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .handler(async ({ context, input }) => {
      await operations.removeConnector(
        refFrom(context, input),
        input.connectorId,
      )
    }),

  setConnectorCredentials: api
    .route({
      method: "PUT",
      path: `${CONNECTOR}/credentials`,
      summary: "Set Meta AI agent connection credentials",
      description:
        "Replaces the keys or client credentials of a connection. It replaces the WHOLE set: a key left out is removed. The kind must match the connection's sign-in type. The values are sent to Meta and never returned; a hidden value (`****`) is refused.",
      tags,
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
    })
    .input(connectorPath.extend(setConnectorCredentialsShape))
    .output(connectorResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .handler(({ context, input }) =>
      operations.setConnectorCredentials(
        refFrom(context, input),
        input.connectorId,
        input.credentials,
      ),
    ),

  setConnectorCertificate: api
    .route({
      method: "PUT",
      path: `${CONNECTOR}/certificate`,
      summary: "Set Meta AI agent connection certificate",
      description:
        "Uploads the client certificate and private key (PEM) a service needs for mutual TLS, and optionally its certificate authority. The key is sent to Meta and never returned; the response shows only the certificate's fingerprint, subject and expiry.",
      tags,
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
    })
    .input(connectorPath.extend(setConnectorCertificateShape))
    .output(connectorResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .handler(({ context, input }) => {
      const { inboxId, connectorId, ...certificate } = input
      return operations.setConnectorCertificate(
        refFrom(context, { inboxId }),
        connectorId,
        certificate,
      )
    }),

  refreshConnectorTools: api
    .route({
      method: "POST",
      path: `${CONNECTOR}/tool-refresh`,
      summary: "Refresh Meta AI agent connection tools",
      description:
        "For an MCP connection: asks Meta to read the server's tools again and returns the sync state. HTTP 200 with `sync: error` means the refresh failed and the previous tools are kept. Other connections have no tools to refresh.",
      tags,
    })
    .input(connectorPath)
    .output(refreshConnectorToolsResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .handler(({ context, input }) =>
      operations.refreshConnectorTools(
        refFrom(context, input),
        input.connectorId,
      ),
    ),

  getConnectorLogs: diagnosticApi
    .route({
      method: "GET",
      path: `${CONNECTOR}/logs`,
      summary: "Get Meta AI agent connection logs",
      description:
        "Returns the failed tool calls of a connection over the last 7 days at most, as events or grouped by cause, with optional success and latency statistics. The text can hold customer data or tokens: it needs a full-access token (a read-only token is refused), is cut at 64 KB per field and is never cached.",
      tags,
    })
    .input(connectorPath.extend(connectorLogsShape))
    .output(connectorLogsResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(({ context, input }) => {
      const { inboxId, connectorId, ...query } = input
      return operations.getConnectorLogs(
        refFrom(context, { inboxId }),
        connectorId,
        query,
      )
    }),

  listTools: diagnosticApi
    .route({
      method: "GET",
      path: META_BUSINESS_AGENT_TOOLS_PATH,
      summary: "List Meta AI agent tools",
      description:
        "Lists the tools of a connection: each is one HTTP call the agent may make, with its parameters and where every value comes from (the agent, a fixed value or the conversation). An MCP connection's tools are Meta's discovery results and are read-only here. Tool definitions can contain secrets (fixed values), so this needs a full-access token: a read-only token is refused.",
      tags,
    })
    .input(connectorPath)
    .output(listToolsResponse)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(async ({ context, input }) => ({
      tools: await operations.listTools(
        refFrom(context, input),
        input.connectorId,
      ),
    })),

  getTool: diagnosticApi
    .route({
      method: "GET",
      path: TOOL,
      summary: "Get Meta AI agent tool",
      description:
        "Returns one tool with its full request definition, including nested body fields and the advanced `transformationSpec` and `userAuthAction` when it has them. Needs a full-access token because fixed values can be secrets.",
      tags,
    })
    .input(toolPath)
    .output(toolResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(({ context, input }) =>
      operations.getTool(
        refFrom(context, input),
        input.connectorId,
        input.toolId,
      ),
    ),

  createTool: api
    .route({
      method: "POST",
      path: META_BUSINESS_AGENT_TOOLS_PATH,
      summary: "Create Meta AI agent tool",
      description:
        "Adds an HTTP call the agent may make on a connection. Path placeholders must match the path parameters, `required` must name defined fields and a fixed value must read as its type. Not allowed on an MCP connection or the store connection. Safe to repeat: a tool with the same name and definition is returned.",
      tags,
      successStatus: 201,
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
    })
    .input(connectorPath.extend(createToolShape))
    .output(toolResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .handler(({ context, input }) => {
      const { inboxId, connectorId, ...tool } = input
      return operations.createTool(
        refFrom(context, { inboxId }),
        connectorId,
        tool,
      )
    }),

  updateTool: api
    .route({
      method: "PATCH",
      path: TOOL,
      summary: "Update Meta AI agent tool",
      description:
        "Changes the parts of a tool you send and keeps the rest: the stored definition is read, merged and sent back whole. `transformationSpec` and `userAuthAction` are replace-only and cannot be cleared. Not allowed on an MCP connection or the store connection.",
      tags,
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
    })
    .input(
      toolPath
        .extend(updateToolShape)
        .refine(hasToolChange, { message: CHANGE_REQUIRED_MESSAGE }),
    )
    .output(toolResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .handler(({ context, input }) => {
      const { inboxId, connectorId, toolId, ...patch } = input
      return operations.updateTool(
        refFrom(context, { inboxId }),
        connectorId,
        toolId,
        patch,
      )
    }),

  removeTool: api
    .route({
      method: "DELETE",
      path: TOOL,
      summary: "Remove Meta AI agent tool",
      description:
        "Removes a tool so the agent stops using it. Removing one that is already gone succeeds. Not allowed on an MCP connection or the store connection. Allowed on a trial-expired workspace.",
      tags,
      successStatus: 204,
    })
    .input(toolPath)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .handler(async ({ context, input }) => {
      await operations.removeTool(
        refFrom(context, input),
        input.connectorId,
        input.toolId,
      )
    }),

  runToolTest: diagnosticApi
    .route({
      method: "POST",
      path: META_BUSINESS_AGENT_TOOL_TEST_RUN_PATH,
      summary: "Run Meta AI agent tool test",
      description:
        "Calls the real service once with the values you give and returns what it answered: `outcome`, the upstream HTTP status and the body (cut at 64 KB). It really calls the service, so a tool that changes data changes it. Never retried: `outcome: unknown` (HTTP 200) means no answer arrived and the call may have happened. Needs a full-access token, is never cached or replayed for an idempotency key, and is limited to 20 a minute per number. A tool of an MCP connection cannot be test-run (`metaBusinessAgentConnectorManaged`): Meta does not say what input it takes.",
      tags,
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
    })
    .input(toolPath.extend(runToolTestShape))
    .output(toolTestResultResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .handler(({ context, input }) => {
      const { inboxId, connectorId, toolId, input: values } = input
      return operations.runToolTest(
        refFrom(context, { inboxId }),
        connectorId,
        toolId,
        values,
        context.resHeaders,
      )
    }),
}
