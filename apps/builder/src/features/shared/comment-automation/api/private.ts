import {
  commentAutomationTestLinkService,
  listAutomationAccounts,
} from "@chatbotx.io/business"
import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  getModerationSummary,
  listModerationLogs,
} from "../lib/moderation-logs"
import {
  listAutomationAccountsRequest,
  listAutomationAccountsResponse,
} from "../schema/account"
import {
  listModerationLogsPrivateResponse,
  listModerationLogsRequest,
  moderationLogFilterSchema,
  moderationSummaryResponse,
} from "../schema/moderation-log"
import {
  createTestLinkRequest,
  createTestLinkResponse,
} from "../schema/test-link"

export const commentAutomationsPrivateAPI = {
  // Same service as the public `commentAutomations.createTestLink`.
  createTestLinkAPI: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/comment-automations/{id}/test-links",
      summary: "Create a Messenger test link",
      tags: ["Comment Automations"],
    })
    .input(createTestLinkRequest.and(withWorkspaceIdSchema))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(createTestLinkResponse)
    .handler(
      async ({ input }) =>
        await commentAutomationTestLinkService.create({
          workspaceId: input.workspaceId,
          automationId: input.id,
          replyRuleId: input.replyRuleId,
          inboxId: input.inboxId,
        }),
    ),

  automationAccountsAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/comment-automations/accounts",
      summary: "List comment automation accounts",
      tags: ["Comment Automations"],
    })
    .input(listAutomationAccountsRequest.and(withWorkspaceIdSchema))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(listAutomationAccountsResponse)
    .handler(async ({ input }) => ({
      accounts: await listAutomationAccounts({
        workspaceId: input.workspaceId,
        type: input.type,
      }),
    })),

  moderationLogsAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/comment-automations/{id}/moderation-logs",
      summary: "List moderated comments",
      tags: ["Comment Automations"],
    })
    .input(listModerationLogsRequest.and(withWorkspaceIdSchema))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(listModerationLogsPrivateResponse)
    .handler(
      async ({ input }) => await listModerationLogs(input.workspaceId, input),
    ),

  moderationSummaryAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/comment-automations/{id}/moderation-summary",
      summary: "Get moderated comments summary",
      tags: ["Comment Automations"],
    })
    .input(moderationLogFilterSchema.and(withWorkspaceIdSchema))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(moderationSummaryResponse)
    .handler(
      async ({ input }) => await getModerationSummary(input.workspaceId, input),
    ),
}
