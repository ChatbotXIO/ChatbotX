import { z } from "zod"
import {
  possibleErrorsOnMetaBusinessAgentConnectors,
  possibleErrorsOnMetaBusinessAgentRead,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { metaBusinessAgentOperations as operations } from "../lib/operations"
import { setRetryAfterOnError } from "../lib/set-retry-after"
import { metaBusinessAgentPrivateInboxRequest } from "../schema/agent"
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
  inWorkspace,
  inWorkspaceInbox,
  ref,
  superAdminOnly,
  tags,
} from "./private-base"

const api = authorizedAPI.use(setRetryAfterOnError)

// Connections and tools. Tool definitions, connector logs and tool test runs are
// super admin only, reads included: fixed values can be secrets and the rest can
// hold customer data (the diagnostic data policy).
export const metaBusinessAgentConnectorsPrivateRouter = {
  listConnectors: api
    .route({
      method: "GET",
      path: `${BASE}/connectors`,
      summary: "List a number's Meta AI agent connections",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(listConnectorsResponse)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(async ({ input }) => ({
      connectors: await operations.listConnectors(ref(input)),
    })),

  getConnector: api
    .route({
      method: "GET",
      path: `${BASE}/connectors/{connectorId}`,
      summary: "Get a Meta AI agent connection",
      tags,
    })
    .input(z.object({ ...inWorkspaceInbox, ...connectorIdShape }))
    .output(connectorResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(({ input }) =>
      operations.getConnector(ref(input), input.connectorId),
    ),

  createConnector: api
    .route({
      method: "POST",
      path: `${BASE}/connectors`,
      summary: "Create a Meta AI agent connection",
      tags,
      successStatus: 201,
    })
    .input(z.object({ ...inWorkspaceInbox, ...createConnectorShape }))
    .output(connectorResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) => {
      const { workspaceId, inboxId, ...connector } = input
      return operations.createConnector({ workspaceId, inboxId }, connector)
    }),

  updateConnector: api
    .route({
      method: "PATCH",
      path: `${BASE}/connectors/{connectorId}`,
      summary: "Update a Meta AI agent connection",
      tags,
    })
    .input(
      z
        .object({
          ...inWorkspaceInbox,
          ...connectorIdShape,
          ...updateConnectorShape,
        })
        .refine(hasConnectorChange, { message: CHANGE_REQUIRED_MESSAGE }),
    )
    .output(connectorResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.updateConnector(ref(input), input.connectorId, {
        description: input.description,
        baseUrl: input.baseUrl,
        userAuthInjection: input.userAuthInjection,
        requiresCertificate: input.requiresCertificate,
      }),
    ),

  removeConnector: api
    .route({
      method: "DELETE",
      path: `${BASE}/connectors/{connectorId}`,
      summary: "Remove a Meta AI agent connection",
      tags,
      successStatus: 204,
    })
    .input(z.object({ ...inWorkspaceInbox, ...connectorIdShape }))
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(async ({ input }) => {
      await operations.removeConnector(ref(input), input.connectorId)
    }),

  setConnectorCredentials: api
    .route({
      method: "PUT",
      path: `${BASE}/connectors/{connectorId}/credentials`,
      summary: "Set a Meta AI agent connection's credentials",
      tags,
    })
    .input(
      z.object({
        ...inWorkspaceInbox,
        ...connectorIdShape,
        ...setConnectorCredentialsShape,
      }),
    )
    .output(connectorResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.setConnectorCredentials(
        ref(input),
        input.connectorId,
        input.credentials,
      ),
    ),

  setConnectorCertificate: api
    .route({
      method: "PUT",
      path: `${BASE}/connectors/{connectorId}/certificate`,
      summary: "Set a Meta AI agent connection's certificate",
      tags,
    })
    .input(
      z.object({
        ...inWorkspaceInbox,
        ...connectorIdShape,
        ...setConnectorCertificateShape,
      }),
    )
    .output(connectorResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.setConnectorCertificate(ref(input), input.connectorId, {
        clientCertificate: input.clientCertificate,
        clientKey: input.clientKey,
        caCertificate: input.caCertificate,
      }),
    ),

  refreshConnectorTools: api
    .route({
      method: "POST",
      path: `${BASE}/connectors/{connectorId}/tool-refresh`,
      summary: "Refresh a Meta AI agent connection's tools",
      tags,
    })
    .input(z.object({ ...inWorkspaceInbox, ...connectorIdShape }))
    .output(refreshConnectorToolsResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.refreshConnectorTools(ref(input), input.connectorId),
    ),

  getConnectorLogs: api
    .route({
      method: "GET",
      path: `${BASE}/connectors/{connectorId}/logs`,
      summary: "Get a Meta AI agent connection's logs",
      tags,
    })
    .input(
      z.object({
        ...inWorkspaceInbox,
        ...connectorIdShape,
        ...connectorLogsShape,
      }),
    )
    .output(connectorLogsResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.getConnectorLogs(ref(input), input.connectorId, {
        since: input.since,
        until: input.until,
        toolId: input.toolId,
        limit: input.limit,
        view: input.view,
        topN: input.topN,
        includeStats: input.includeStats,
      }),
    ),

  listTools: api
    .route({
      method: "GET",
      path: `${BASE}/connectors/{connectorId}/tools`,
      summary: "List a Meta AI agent connection's tools",
      tags,
    })
    .input(z.object({ ...inWorkspaceInbox, ...connectorIdShape }))
    .output(listToolsResponse)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(async ({ input }) => ({
      tools: await operations.listTools(ref(input), input.connectorId),
    })),

  getTool: api
    .route({
      method: "GET",
      path: `${BASE}/connectors/{connectorId}/tools/{toolId}`,
      summary: "Get a Meta AI agent tool",
      tags,
    })
    .input(
      z.object({ ...inWorkspaceInbox, ...connectorIdShape, ...toolIdShape }),
    )
    .output(toolResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.getTool(ref(input), input.connectorId, input.toolId),
    ),

  createTool: api
    .route({
      method: "POST",
      path: `${BASE}/connectors/{connectorId}/tools`,
      summary: "Create a Meta AI agent tool",
      tags,
      successStatus: 201,
    })
    .input(
      z.object({
        ...inWorkspaceInbox,
        ...connectorIdShape,
        ...createToolShape,
      }),
    )
    .output(toolResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.createTool(ref(input), input.connectorId, {
        name: input.name,
        description: input.description,
        request: input.request,
        requiresUserAuth: input.requiresUserAuth,
        transformationSpec: input.transformationSpec,
        userAuthAction: input.userAuthAction,
      }),
    ),

  updateTool: api
    .route({
      method: "PATCH",
      path: `${BASE}/connectors/{connectorId}/tools/{toolId}`,
      summary: "Update a Meta AI agent tool",
      tags,
    })
    .input(
      z
        .object({
          ...inWorkspaceInbox,
          ...connectorIdShape,
          ...toolIdShape,
          ...updateToolShape,
        })
        .refine(hasToolChange, { message: CHANGE_REQUIRED_MESSAGE }),
    )
    .output(toolResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.updateTool(ref(input), input.connectorId, input.toolId, {
        name: input.name,
        description: input.description,
        request: input.request,
        requiresUserAuth: input.requiresUserAuth,
        transformationSpec: input.transformationSpec,
        userAuthAction: input.userAuthAction,
      }),
    ),

  removeTool: api
    .route({
      method: "DELETE",
      path: `${BASE}/connectors/{connectorId}/tools/{toolId}`,
      summary: "Remove a Meta AI agent tool",
      tags,
      successStatus: 204,
    })
    .input(
      z.object({ ...inWorkspaceInbox, ...connectorIdShape, ...toolIdShape }),
    )
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(async ({ input }) => {
      await operations.removeTool(ref(input), input.connectorId, input.toolId)
    }),

  runToolTest: api
    .route({
      method: "POST",
      path: `${BASE}/connectors/{connectorId}/tools/{toolId}/test-runs`,
      summary: "Run a Meta AI agent tool test",
      tags,
    })
    .input(
      z.object({
        ...inWorkspaceInbox,
        ...connectorIdShape,
        ...toolIdShape,
        ...runToolTestShape,
      }),
    )
    .output(toolTestResultResource)
    .errors(possibleErrorsOnMetaBusinessAgentConnectors)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ context, input }) =>
      operations.runToolTest(
        ref(input),
        input.connectorId,
        input.toolId,
        input.input,
        context.resHeaders,
      ),
    ),
}
