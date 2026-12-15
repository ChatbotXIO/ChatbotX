import {
  commentAutomationService,
  commentAutomationTestLinkErrors,
  commentAutomationTestLinkService,
  listAutomationAccounts,
} from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  declareBusinessErrors,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { processMissedComments } from "../lib/missed-comments/process-missed-comments"
import { MISSED_COMMENTS_SCAN_DAYS } from "../lib/missed-comments/types"
import {
  getModerationSummary,
  listModerationLogs,
} from "../lib/moderation-logs"
import {
  listAutomationAccountsRequest,
  listAutomationAccountsResponse,
} from "../schema/account"
import {
  listModerationLogsRequest,
  listModerationLogsResponse,
  moderationLogFilterSchema,
  moderationSummaryResponse,
} from "../schema/moderation-log"
import {
  createTestLinkRequest,
  createTestLinkResponse,
} from "../schema/test-link"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("automation")

const automationIdSchema = zodBigintAsString().describe(
  "Comment automation id, from any channel. Get it from `fbComments.list`, `igComments.list`, `threadsComments.list` or `tiktokComments.list`.",
)

const processMissedCommentsResponse = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("done"),
    scanned: z.number().describe("Comments found on the post in the window."),
    skipped: z
      .number()
      .describe("Comments this automation had already handled."),
    queued: z.number().describe("Comments queued to be answered now."),
    failed: z.number().describe("Comments that could not be queued."),
  }),
  z.object({
    status: z.literal("failed"),
    reason: z
      .enum([
        "notSinglePost",
        "inactive",
        "outsideSchedule",
        "workspaceInactive",
        "alreadyRunning",
        "integrationNotFound",
        "fetchFailed",
      ])
      .describe(
        "Why nothing ran: the automation must target exactly one post (`notSinglePost`), be active and inside its schedule, the workspace must be active, no run may already be in progress, and the channel must be connected.",
      ),
  }),
])

export const commentAutomationsPublicRouter = {
  createTestLink: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/comment-automations/{id}/test-links",
      summary: "Create a Messenger test link",
      description:
        "Makes a one-time m.me link that sends this Messenger comment automation's private reply (text or flow) — or one reply rule's — to whoever opens it, so it can be checked in your own Messenger before real customers see it. Nothing is counted in the automation's stats. The link expires after 15 minutes.",
      tags: ["Comment Automations"],
    })
    .input(createTestLinkRequest)
    .output(createTestLinkResponse)
    .errors({
      ...possibleErrorsOnFindingResource,
      ...declareBusinessErrors(commentAutomationTestLinkErrors, [
        "replyRuleNotFound",
        "privateReplyNotTestable",
        "accountRequired",
      ]),
    })
    .handler(
      async ({ context, input }) =>
        await commentAutomationTestLinkService.create({
          workspaceId: context.workspace.id,
          automationId: input.id,
          replyRuleId: input.replyRuleId,
          inboxId: input.inboxId,
        }),
    ),

  listAccounts: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/comment-automations/accounts",
      summary: "List comment automation accounts",
      description:
        "Returns the connected accounts (Facebook Pages, Instagram accounts, Threads profiles, TikTok accounts) of one automation channel `type`. Pass an account's `inboxId` to `fbComments`, `igComments`, `igStories`, `threadsComments` or `tiktokComments` create/update so the automation answers on that account only; leave `inboxId` null to answer on every account of the channel.",
      tags: ["Comment Automations"],
    })
    .input(listAutomationAccountsRequest)
    .output(listAutomationAccountsResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => ({
      accounts: await listAutomationAccounts({
        workspaceId: context.workspace.id,
        type: input.type,
      }),
    })),

  processMissedComments: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/comment-automations/{id}/missed-comment-runs",
      summary: "Process missed comments",
      description: `Re-reads the last ${MISSED_COMMENTS_SCAN_DAYS} days of comments on the automation's single post and answers every one it has not handled yet. Replies and DMs are really sent, spaced out over time. Poll \`commentAutomations.getMissedCommentRun\` until the run finishes.`,
      tags: ["Comment Automations"],
    })
    .input(z.object({ id: automationIdSchema }))
    .output(processMissedCommentsResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await processMissedComments({
          workspaceId: context.workspace.id,
          id: input.id,
        }),
    ),

  getMissedCommentRun: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/comment-automations/{id}/missed-comment-runs",
      summary: "Get missed comments run status",
      description:
        "Tells whether a run started by `commentAutomations.processMissedComments` is still scanning or replying for this automation; a new run is refused while one is in progress.",
      tags: ["Comment Automations"],
    })
    .input(z.object({ id: automationIdSchema }))
    .output(
      z.object({
        inProgress: z
          .boolean()
          .describe("Whether a missed comments run is still going."),
      }),
    )
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      await commentAutomationService.findOrFail({ workspaceId, id: input.id })
      const running =
        await commentAutomationService.findMissedCommentsInProgress({
          workspaceId,
          automationIds: [input.id],
        })
      return { inProgress: running.includes(input.id) }
    }),

  listModerationLogs: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/comment-automations/{id}/moderation-logs",
      summary: "List moderated comments",
      description:
        "Lists the comments this automation hid or deleted, newest first, and why: `source: rule` names the hide rule that matched (and the keyword), `source: ai` carries the AI moderation categories and its one-sentence reason. `commentText` is kept even after a delete. Filter by comment time (`from`/`to`), `action` and `source`. Get the automation `id` from `fbComments.list`, `igComments.list`, `threadsComments.list` or `tiktokComments.list`.",
      tags: ["Comment Automations"],
    })
    .input(listModerationLogsRequest)
    .output(listModerationLogsResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const result = await listModerationLogs(context.workspace.id, input)
      // PII minimization: the dialog shows who commented; an `automation`
      // token gets ids it can resolve through the contacts API instead.
      return {
        ...result,
        data: result.data.map(
          ({ fullName: _fullName, avatar: _avatar, ...row }) => row,
        ),
      }
    }),

  getModerationSummary: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/comment-automations/{id}/moderation-summary",
      summary: "Get moderated comments summary",
      description:
        "Counts the comments this automation hid or deleted, split by action (hidden/deleted), source (hide rule/AI) and channel outcome (failed/pending). Same filters as `commentAutomations.listModerationLogs`.",
      tags: ["Comment Automations"],
    })
    .input(moderationLogFilterSchema)
    .output(moderationSummaryResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await getModerationSummary(context.workspace.id, input),
    ),
}
