import { socialPostApprovalService } from "@chatbotx.io/business"
import { z } from "zod"
import { assertWorkspaceNotBlocked } from "@/lib/workspace-quota"
import {
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { SOCIAL_POST_REJECT_POST_PATH } from "../lib/api-paths"
import {
  approveManySocialPostsRequest,
  approveManySocialPostsResponse,
  approveSocialPostRequest,
  socialPostIdRequest,
  socialPostResource,
} from "../schema"
import { possibleErrorsOnDecidingPost } from "./approval-errors"

const tags = ["Posts"]
const inWorkspace = { workspaceId: z.string() }
const base = "/workspaces/{workspaceId}/social-posts"

/**
 * Deciding the posts an AI series wrote. There is deliberately NO public
 * counterpart: a person must approve before anything is published (invariant
 * 23 exception, `docs/agents/invariants.md`). These are the only callers of
 * `socialPostApprovalService`, so they are session procedures behind the Posts
 * page permission, and the actor is always the signed-in member.
 */
export const socialPostsApprovalAPIs = {
  privateApproveSocialPostAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${base}/{id}/approve`,
      summary: "Approve an AI-written post",
      tags,
    })
    .input(approveSocialPostRequest.extend(inWorkspace))
    .output(socialPostResource)
    .errors(possibleErrorsOnDecidingPost)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      await assertWorkspaceNotBlocked(context.workspace.ownerId)
      return await socialPostApprovalService.approve({
        acknowledgeChanges: input.acknowledgeChanges,
        actor: { kind: "member", userId: context.user.id },
        expectedUpdatedAt: new Date(input.expectedUpdatedAt),
        scheduledAt: input.scheduledAt
          ? new Date(input.scheduledAt)
          : undefined,
        socialPostId: input.id,
        workspaceId: context.workspace.id,
      })
    }),

  privateRejectSocialPostAPI: authorizedAPI
    .route({
      method: "POST",
      path: SOCIAL_POST_REJECT_POST_PATH,
      summary: "Reject an AI-written post",
      tags,
    })
    .input(socialPostIdRequest.extend(inWorkspace))
    .output(socialPostResource)
    .errors(possibleErrorsOnDecidingPost)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(
      async ({ context, input }) =>
        await socialPostApprovalService.reject({
          actor: { kind: "member", userId: context.user.id },
          socialPostId: input.id,
          workspaceId: context.workspace.id,
        }),
    ),

  privateApproveManySocialPostsAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${base}/approve-many`,
      summary: "Approve several AI-written posts at their planned times",
      tags,
    })
    .input(approveManySocialPostsRequest.extend(inWorkspace))
    .output(approveManySocialPostsResponse)
    .errors(possibleErrorsOnDecidingPost)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      await assertWorkspaceNotBlocked(context.workspace.ownerId)
      return {
        results: await socialPostApprovalService.approveMany({
          actor: { kind: "member", userId: context.user.id },
          posts: input.posts.map((post) => ({
            id: post.id,
            updatedAt: new Date(post.updatedAt),
          })),
          workspaceId: context.workspace.id,
        }),
      }
    }),
}
