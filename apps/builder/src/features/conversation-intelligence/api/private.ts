import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { possibleErrorsOnMutatingResource } from "@/lib/orpc/orpc-error-helper"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  disableIntelligence,
  getEvidence,
  getIntelligence,
  getIntelligenceAnalysis,
  getIntelligenceSettings,
  listIntelligenceHistory,
  listIntelligenceVersions,
  listModels,
  requestIntelligence,
  updateIntelligenceSettings,
} from "../lib/operations"
import {
  analysisVersionRequest,
  analyzeRequest,
  conversationRequest,
  disableRequest,
  evidenceRequest,
  historyRequest,
  settingsRequest,
  versionsRequest,
} from "../schema/action"
import { intelligenceErrors } from "../schema/errors"
import {
  analysisRequestResource,
  analysisResource,
  evidenceResource,
  historyResource,
  intelligenceResource,
  modelCatalogResource,
  settingsResource,
  versionsResource,
} from "../schema/resource"
import { intelligenceIssuesPrivate } from "./private-issues"
import { intelligenceReportsPrivate } from "./private-reports"

const workspace = z.object({ workspaceId: zodBigintAsString() })
const base = authorizedAPI.errors({
  ...possibleErrorsOnMutatingResource,
  ...intelligenceErrors,
})
export const conversationIntelligenceAPI = {
  ...intelligenceIssuesPrivate,
  ...intelligenceReportsPrivate,
  listHistory: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/{id}/history",
    })
    .input(historyRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(historyResource)
    .handler(({ context, input }) =>
      listIntelligenceHistory(
        { ...context, member: context.workspaceMember },
        input,
      ),
    ),
  listVersions: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/{id}/versions",
    })
    .input(versionsRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(versionsResource)
    .handler(({ context, input }) =>
      listIntelligenceVersions(
        { ...context, member: context.workspaceMember },
        input,
      ),
    ),
  getAnalysis: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/{id}/analysis",
    })
    .input(analysisVersionRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(analysisResource)
    .handler(({ context, input }) =>
      getIntelligenceAnalysis(
        { ...context, member: context.workspaceMember },
        input,
      ),
    ),
  getSettings: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/settings",
    })
    .input(workspace)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(settingsResource)
    .handler(({ context }) =>
      getIntelligenceSettings({ ...context, member: context.workspaceMember }),
    ),
  listModels: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/models",
    })
    .input(workspace)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(modelCatalogResource)
    .handler(({ context }) =>
      listModels({ ...context, member: context.workspaceMember }),
    ),
  updateSettings: base
    .route({
      method: "PATCH",
      path: "/workspaces/{workspaceId}/conversation-intelligence/settings",
    })
    .input(settingsRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(settingsResource)
    .handler(({ context, input: { workspaceId: _, ...input } }) =>
      updateIntelligenceSettings(
        { ...context, member: context.workspaceMember },
        input,
      ),
    ),
  disable: base
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/conversation-intelligence/disable",
    })
    .input(disableRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(settingsResource)
    .handler(({ context, input }) =>
      disableIntelligence(
        { ...context, member: context.workspaceMember },
        input.expectedVersion,
      ),
    ),
  get: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/{id}",
    })
    .input(conversationRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(intelligenceResource)
    .handler(({ context, input }) =>
      getIntelligence(
        { ...context, member: context.workspaceMember },
        input.id,
      ),
    ),
  analyze: base
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/conversation-intelligence/{id}/analyze",
    })
    .input(analyzeRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(analysisRequestResource)
    .handler(({ context, input }) =>
      requestIntelligence(
        { ...context, member: context.workspaceMember },
        input,
      ),
    ),
  getEvidence: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/{id}/evidence/{referenceId}",
    })
    .input(evidenceRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(evidenceResource)
    .handler(({ context, input }) =>
      getEvidence({ ...context, member: context.workspaceMember }, input),
    ),
}
