import { aiSeriesService } from "@chatbotx.io/business"
import { z } from "zod"
import {
  possibleErrorsOnChangingAiSeries,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
} from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { aiSeriesOperations } from "../lib/ai-series-operations"
import { AI_SERIES_PAUSE_POST_PATH } from "../lib/api-paths"
import { awaitingApprovalOperations } from "../lib/awaiting-approval-operations"
import {
  aiSeriesIdRequest,
  aiSeriesResource,
  checkAiSeriesUpdateNamesAChange,
  createAiSeriesRequest,
  createAiSeriesResource,
  listAiSeriesRequest,
  listAiSeriesResource,
  listAiSeriesRunsRequest,
  listAiSeriesRunsResource,
  listAwaitingApprovalRequest,
  listAwaitingApprovalResponse,
  updateAiSeriesFields,
} from "../schema"

const tags = ["Posts"]
const inWorkspace = { workspaceId: z.string() }
const base = "/workspaces/{workspaceId}/social-posts/ai/series"
const AWAITING_APPROVAL_PATH =
  "/workspaces/{workspaceId}/social-posts/ai/waiting"

/**
 * The Posts page's session procedures for AI series: the public request shape
 * plus the workspace id, the same operation, behind the `broadcast` page
 * permission.
 */
export const socialPostsAiSeriesAPIs = {
  privateCreateAiSeriesAPI: authorizedAPI
    .route({
      method: "POST",
      path: base,
      summary: "Create AI post series",
      tags,
    })
    .input(createAiSeriesRequest.extend(inWorkspace))
    .output(createAiSeriesResource)
    .errors(possibleErrorsOnChangingAiSeries)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await aiSeriesOperations.create(
        context.workspace,
        { createdById: context.user.id, createdVia: "ui" },
        request,
      )
    }),

  privateListAiSeriesAPI: authorizedAPI
    .route({ method: "GET", path: base, summary: "List AI post series", tags })
    .input(listAiSeriesRequest.extend(inWorkspace))
    .output(listAiSeriesResource)
    .errors(possibleErrorsOnListingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ input }) => {
      const { workspaceId, ...request } = input
      return await aiSeriesService.list({ ...request, workspaceId })
    }),

  privateGetAiSeriesAPI: authorizedAPI
    .route({
      method: "GET",
      path: `${base}/{id}`,
      summary: "Get AI post series",
      tags,
    })
    .input(aiSeriesIdRequest.extend(inWorkspace))
    .output(aiSeriesResource)
    .errors(possibleErrorsOnFindingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ input }) => {
      const { workspaceId, ...request } = input
      return await aiSeriesService.get({ ...request, workspaceId })
    }),

  privateUpdateAiSeriesAPI: authorizedAPI
    .route({
      method: "PATCH",
      path: `${base}/{id}`,
      summary: "Update AI post series",
      tags,
    })
    .input(
      updateAiSeriesFields
        .extend(inWorkspace)
        .superRefine(checkAiSeriesUpdateNamesAChange),
    )
    .output(aiSeriesResource)
    .errors(possibleErrorsOnChangingAiSeries)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await aiSeriesOperations.update(context.workspace, request)
    }),

  privatePauseAiSeriesAPI: authorizedAPI
    .route({
      method: "POST",
      path: AI_SERIES_PAUSE_POST_PATH,
      summary: "Pause AI post series",
      tags,
    })
    .input(aiSeriesIdRequest.extend(inWorkspace))
    .output(aiSeriesResource)
    .errors(possibleErrorsOnChangingAiSeries)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ input }) => {
      const { workspaceId, ...request } = input
      return await aiSeriesService.pause({ ...request, workspaceId })
    }),

  privateResumeAiSeriesAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${base}/{id}/resume`,
      summary: "Resume AI post series",
      tags,
    })
    .input(aiSeriesIdRequest.extend(inWorkspace))
    .output(aiSeriesResource)
    .errors(possibleErrorsOnChangingAiSeries)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await aiSeriesOperations.resume(context.workspace, request)
    }),

  privateEndAiSeriesAPI: authorizedAPI
    .route({
      method: "DELETE",
      path: `${base}/{id}`,
      summary: "End AI post series",
      tags,
    })
    .input(aiSeriesIdRequest.extend(inWorkspace))
    .output(aiSeriesResource)
    .errors(possibleErrorsOnChangingAiSeries)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ input }) => {
      const { workspaceId, ...request } = input
      return await aiSeriesService.end({ ...request, workspaceId })
    }),

  privateListAiSeriesRunsAPI: authorizedAPI
    .route({
      method: "GET",
      path: `${base}/{id}/runs`,
      summary: "List AI post series runs",
      tags,
    })
    .input(listAiSeriesRunsRequest.extend(inWorkspace))
    .output(listAiSeriesRunsResource)
    .errors(possibleErrorsOnFindingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ input }) => {
      const { workspaceId, ...request } = input
      return await aiSeriesService.listRuns({ ...request, workspaceId })
    }),

  privateListAwaitingApprovalSocialPostsAPI: authorizedAPI
    .route({
      method: "GET",
      path: AWAITING_APPROVAL_PATH,
      summary: "List posts waiting for approval",
      tags,
    })
    .input(listAwaitingApprovalRequest.extend(inWorkspace))
    .output(listAwaitingApprovalResponse)
    .errors(possibleErrorsOnListingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ input }) => {
      const { workspaceId, ...request } = input
      return await awaitingApprovalOperations.list(workspaceId, request)
    }),
}
