import {
  conversationMemberScope,
  conversationService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { resyncConversationMessages } from "@chatbotx.io/channel-registry/coexist/contact-resync"
import {
  requestConversationThreadControl,
  syncConversationThreadOwner,
} from "@chatbotx.io/channel-registry/thread-control"
import {
  channelTypes,
  conversationBotCategories,
  conversationStatuses,
} from "@chatbotx.io/database/partials"
import z from "zod"
import { successResponse } from "@/features/common/schema"
import { contactFilterCriteriaSchema } from "@/features/contact-filter"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingWithCursor,
  possibleErrorsOnMarkingOrder,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnSyncingMessages,
  possibleErrorsOnThreadControl,
} from "@/lib/orpc/orpc-error-helper"
import {
  assertConversationAccessForCaller,
  callerCanViewEmailAndPhone,
  conversationScopeForCaller,
} from "@/lib/public-api/member-scope"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { mapThreadControlError } from "../lib/thread-control-errors"
import {
  findConversation,
  listConversations,
} from "../queries/list-conversations.query"
import { listConversationParticipants } from "../queries/list-participants.query"
import { listWebsiteSources } from "../queries/list-website-sources.query"
import {
  assignConversationPublicRequest,
  conversationIdPathParam,
  disableBotPublicRequest,
  getConversationPublicResponse,
  listConversationParticipantsRequest,
  orderMarkResponse,
  syncConversationMessagesPublicRequest,
  syncConversationMessagesPublicResponse,
  threadControlPublicRequest,
  threadControlPublicResponse,
} from "../schema/public"
import {
  conversationCursorPaging,
  inboxFilterShape,
  refineInboxFilters,
} from "../schema/query"
import {
  listConversationParticipantsResponse,
  listConversationsCompactResponse,
  listConversationsResponse,
} from "../schema/resource"
import {
  listWebsiteSourcesRequest,
  listWebsiteSourcesResponse,
} from "../schema/website-sources"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("inbox")

// English copy for the shared UI error mapper (the builder passes its i18n).
const THREAD_CONTROL_ERROR_COPY = {
  "conversationRouting.errors.unsupported":
    "This channel does not support thread control.",
  "conversationRouting.errors.actionFailed":
    "The channel could not apply the thread-control action.",
} as const

/**
 * The parsed value of a JSON text, also when the text is still URL-encoded
 * (a client that encodes twice). `undefined` when it is neither: JSON never
 * parses to `undefined`. The text is tried as-is first, because oRPC has
 * already URL-decoded the query and a literal `%` in a value (`"50%"`) would
 * make a second decode throw.
 */
const parseJsonText = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    try {
      return JSON.parse(decodeURIComponent(text))
    } catch {
      return
    }
  }
}

const isJsonContainer = (value: unknown): boolean =>
  typeof value === "object" && value !== null

/**
 * A filter sent as a query parameter, in any of these forms:
 * - a JSON-encoded string (`tags=["unread"]`);
 * - an already-decoded array or object (`tags[0]=unread`, the bracket form the
 *   MCP server sends);
 * - an array holding one JSON-encoded string (`tags[0]=["unread"]`, what the
 *   CLI sends for `--tags '["unread"]'`).
 * A string that is not valid JSON falls through to the schema as-is and fails
 * there, so a malformed filter is a validation error (422), never a filter
 * silently dropped.
 */
function jsonQueryParam<T>(schema: z.ZodType<T>) {
  return z.preprocess((val) => {
    if (val === undefined || val === null || val === "") {
      return
    }
    if (typeof val === "string") {
      const parsed = parseJsonText(val)
      return parsed === undefined ? val : parsed
    }
    if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
      const parsed = parseJsonText(val[0])
      return isJsonContainer(parsed) ? parsed : val
    }
    return val
  }, schema)
}

const listConversationsQueryRequest = z
  .object({
    botCategory: conversationBotCategories
      .optional()
      .describe("Restrict to conversations in this bot lifecycle category."),
    assignedId: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Restrict to conversations assigned to this user/inbox-team id (`u_<id>`/`t_<id>`), or null for unassigned. For several assignees use `assignedIds`; the two cannot be combined.",
      ),
    channel: channelTypes
      .optional()
      .describe("Restrict to conversations on this channel."),
    status: jsonQueryParam(
      z
        .array(conversationStatuses)
        .optional()
        .describe(
          "Deprecated: accepted and ignored. Pass the statuses in `tags` instead.",
        ),
    ),
    keyword: z
      .string()
      .max(200)
      .optional()
      .describe(
        "Case-insensitive match against the conversation's contact name, email, or phone. A multi-word keyword matches when every word appears in the contact's first or last name, in any order (max 6 words).",
      ),
    botEnabled: z
      .preprocess((val) => {
        if (val === "true") {
          return true
        }
        if (val === "false") {
          return false
        }
        return val
      }, z.boolean().nullish())
      .describe("Restrict to conversations with the bot enabled or disabled."),
    tags: jsonQueryParam(
      z
        .array(conversationStatuses)
        .optional()
        .describe(
          "Restrict to conversations in these statuses (all of them), not contact tags (use `tagIds` for those). Sent as a JSON-encoded array. `noAdminReply` is the same as `replyState=unreplied` and `archived` the same as `resolution=closed`; prefer those. `slaBreaching` = an open response-SLA window within its breaching threshold, `slaBreached` = an open window past its deadline; they are mutually exclusive and need a response SLA policy (`responseSla.get`).",
        ),
    ),
    contactFilter: jsonQueryParam(
      contactFilterCriteriaSchema
        .optional()
        .describe(
          "Structured filter for advanced matching on the conversation's contact. Sent as a JSON-encoded object. See `contacts.listFilterFields` for the field/operator reference.",
        ),
    ),
    view: z
      .enum(["full", "compact"])
      .default("full")
      .describe(
        "Response detail level. `compact` omits ad attribution and thread-control metadata from contact inboxes.",
      ),
    ...inboxFilterShape,
    ...conversationCursorPaging,
  })
  .superRefine(refineInboxFilters)

export const conversationsPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversations",
      summary: "List conversations",
      description:
        "Use this to find conversations by channel, assignee, tags, orders, source post or contact filter before inspecting one with `conversations.get`. Returns cursor-paginated workspace conversations, open ones (not archived) by default. Filters combine with AND. Useful combinations: `kind=comment` (post comment threads) or `kind=direct` (chats and email); `replyState=unreplied` with `order=waitingLongest` for who has waited longest; `resolution=closed` for archived conversations; `tagIds` with `tagMatch` and `excludeTagIds` or `untagged` for tags; `assignedIds` for users, teams or `unassigned`; `hasOrder`, `orderStatuses` and `excludeOrderStatuses` for linked orders; `postIds` and `excludePostIds` for the comments of posts; `hasPhone` and `hasEmail` for conversations whose contact has (or lacks) a phone number or an email in its profile; `orderMarked`, `privateReplyStatus` and `postLiveState` for comment threads; `aiState` for direct conversations (`handling`, `paused`, `turnedOff`, `handedOver`); `providerAiState` (`handling`, `turnedOff`, `handedOver`) for direct conversations by the channel provider's business AI routing on WhatsApp and Messenger (independent of the local bot, so it combines with `aiState`, `botCategory` and `botEnabled`); `dateField` (`created` = first customer message, `updated` = activity, archive / assignment or tag change) with `from` and `to`, optionally narrowed to a window of the day with `hourFrom`, `hourTo` and `timezone`. `adIds` or `adProviders` (with `adMatch` and `adRelation`), `websiteUrls` and `websiteParams` (with `websiteMatch` and `websiteRelation`), and `postSourceMode=privateReplyDm` with `postIds` select the direct conversations of customers who came from an ad, a web page or a post; they never match a comment or email thread, and only cover what was recorded since the matching tracking began. Conversations whose livestream state was never recorded match neither side of `postLiveState`. `hasPhone` and `hasEmail` read the contact's current profile, so they have no unknown state and change as the contact's phone or email is set or cleared. Id filters name the operation that lists them (`tags.list`, `channelPostManagement.list`, `workspaceMembers.list`, `inboxTeams.list`); an id that is not in this workspace is rejected with a validation error. `adIds`, `websiteUrls` and `websiteParams` are values (from `ads.listReferralAds` and `conversations.listWebsiteSources`), not ids: one nobody came from matches nothing, without an error. Array filters are query parameters in bracket form, for example `tagIds[0]=123&tagIds[1]=456`. The legacy filters `tags` and `contactFilter` are JSON-encoded, for example `tags=[\"unread\"]`; `tags` also accepts `tags[0]=unread`. `contactFilter` is the JSON of the criteria object from `contacts.listFilterFields`. A value that is not valid JSON, or does not match the filter's shape, is rejected with a validation error instead of being ignored. `status` and `sort` are deprecated: they are accepted and ignored. The list is a live view: conversations can move between pages while you page, so a conversation may be missed or repeated. A `cursor` that cannot be decoded, or that was issued for a different `order`, is rejected with `invalidCursor`.",
      tags: ["Conversations"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "default",
      }),
    })
    .input(listConversationsQueryRequest)
    .output(
      z.union([listConversationsResponse, listConversationsCompactResponse]),
    )
    .errors(possibleErrorsOnListingWithCursor)
    .handler(async ({ context, input }) => {
      // Mobile (member) callers: restricted to their chat scope, email/phone
      // masked without the permission. Workspace tokens stay workspace-level.
      const access = await conversationScopeForCaller(context)
      const { view, ...request } = input
      const listAccess = {
        includeEmailAndPhone: callerCanViewEmailAndPhone(context),
        scopeWhere: conversationMemberScope.where(access),
        // No client-side storage resolver on API callers: return full URLs.
        publicUrls: true,
      }
      // Email and phone are already masked by `listConversations` with the
      // same `includeEmailAndPhone` permission.
      return await listConversations(
        { ...request, workspaceId: context.workspace.id },
        { ...listAccess, view },
      )
    }),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversations/{id}",
      summary: "Get conversation",
      description:
        "Use this to inspect one conversation's contact, channel, assignee, and status after locating it with `conversations.list`. Call `conversations.assign` to change its assignee.",
      tags: ["Conversations"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "default",
      }),
    })
    .input(conversationIdPathParam)
    .output(getConversationPublicResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      await assertConversationAccessForCaller(context, input.id)
      return await findConversation(
        {
          id: input.id,
          workspaceId: context.workspace.id,
        },
        {
          publicUrls: true,
          includeEmailAndPhone: callerCanViewEmailAndPhone(context),
        },
      )
    }),

  listWebsiteSources: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversations/website-sources",
      summary: "List website pages and campaign parameters",
      description:
        "Lists the pages (`referenceType=webPage`, `https://host/path`) or campaign parameters (`referenceType=webParam`, `utm_source=value`) the workspace's website visitors came through, oldest recorded first, so you can pick values for the `websiteUrls` and `websiteParams` filters of `conversations.list` (their `id` is the value of the website contact filter conditions). Only what was recorded after website tracking started is listed, and a workspace keeps at most 5000 values. `search` matches the start of the value: the scheme is optional and the case of scheme and host does not matter, the path is exact. Page through with `cursor`.",
      tags: ["Conversations"],
    })
    .input(listWebsiteSourcesRequest)
    .output(listWebsiteSourcesResponse)
    .errors(possibleErrorsOnListingWithCursor)
    .handler(
      async ({ context, input }) =>
        await listWebsiteSources({
          ...input,
          workspaceId: context.workspace.id,
        }),
    ),

  listParticipants: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversations/{id}/participants",
      summary: "List conversation participants",
      description:
        "Lists the workspace members who replied in the conversation from the Inbox (typed messages, files, products, flows, nodes and templates), most recent reply first, with the time of each member's latest reply. Only replies sent after this was introduced are counted. `conversations.list` and `conversations.get` carry a `recentParticipants` preview of the latest three; page through this for everyone with `cursor`.",
      tags: ["Conversations"],
    })
    .input(listConversationParticipantsRequest)
    .output(listConversationParticipantsResponse)
    .errors({
      ...possibleErrorsOnFindingResource,
      ...possibleErrorsOnListingWithCursor,
    })
    .handler(async ({ context, input }) => {
      await assertConversationAccessForCaller(context, input.id)
      return await listConversationParticipants({
        workspaceId: context.workspace.id,
        conversationId: input.id,
        cursor: input.cursor,
        perPage: input.perPage,
      })
    }),

  // Single-conversation, path-addressed — not the private bulk
  // `POST /conversations/assign` shape, which takes contact ids directly.
  // `assignedBy`/`userId` are omitted throughout this router: a workspace
  // token has no user, and every action below treats the actor as optional
  // (see docs/developer/workspace-api-tokens.md).
  assign: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/assign",
      summary: "Assign or unassign conversation to user or inbox team",
      description:
        "Changes a conversation's user or inbox-team assignee, or clears it when `assignedId` is null. Call `conversations.get` first to inspect the current assignee and `conversations.list` to find the id.",
      tags: ["Conversations"],
      spec: mcpSpec({
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
        visibility: "default",
      }),
    })
    .input(assignConversationPublicRequest.and(conversationIdPathParam))
    .output(successResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id

      const conversation = await assertConversationAccessForCaller(
        context,
        input.id,
      )

      await conversationService.assignOne({
        workspaceId,
        conversation,
        assignedId: input.assignedId,
        assignedBy: context.member?.userId,
        triggerContext: {
          triggerSource: "api",
          triggerHandler: "assignConversation",
        },
      })
      return { success: true as const }
    }),

  archive: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/archive",
      summary: "Archive conversation",
      description:
        "Archives the conversation (the inbox calls it completing the task), removing it from the default inbox view. A new message from the contact brings it back by itself, on every channel, including a conversation archived by a flow, a trigger or an AI action. Use `conversations.list` with `resolution=closed` (or `all`) to find archived conversations again.",
      tags: ["Conversations"],
    })
    .input(conversationIdPathParam)
    .output(successResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      await assertConversationAccessForCaller(context, input.id)
      await conversationService.archiveByIds({
        workspaceId,
        ids: [input.id],
        userId: context.member?.userId,
        triggerContext: {
          triggerSource: "api",
          triggerHandler: "archiveConversationAction",
          triggerType: "conversation_archived",
        },
      })
      return { success: true as const }
    }),

  unarchive: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/unarchive",
      summary: "Unarchive conversation",
      description:
        "Reverses `conversations.archive`, restoring the conversation to the default inbox view. A new message from the contact does the same by itself. Reopening a conversation that is not archived succeeds and changes nothing.",
      tags: ["Conversations"],
    })
    .input(conversationIdPathParam)
    .output(successResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      await assertConversationAccessForCaller(context, input.id)
      await conversationService.unarchiveByIds({
        workspaceId,
        ids: [input.id],
        userId: context.member?.userId,
        triggerContext: {
          triggerSource: "api",
          triggerHandler: "unarchiveConversationAction",
          triggerType: "conversation_unarchived",
        },
      })
      return { success: true as const }
    }),

  markOrder: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/mark-order",
      summary: "Mark comment conversation as order created",
      description:
        "Marks a comment conversation (a post comment thread) as an order created, so it can be found with `conversations.list` `orderMarked=true` and left out with `orderMarked=false`. Marking an already marked conversation succeeds and changes nothing. Returns `orderMarkedAt`, the moment it was marked. Comment conversations only: any other conversation answers 422 `orderMarkNotSupported`. Use `conversations.unmarkOrder` to reverse.",
      tags: ["Conversations"],
    })
    .input(conversationIdPathParam)
    .output(orderMarkResponse)
    .errors(possibleErrorsOnMarkingOrder)
    .handler(async ({ context, input }) => {
      const conversation = await assertConversationAccessForCaller(
        context,
        input.id,
      )
      return await conversationService.applyOrderMark({
        workspaceId: context.workspace.id,
        conversation,
        marked: true,
      })
    }),

  unmarkOrder: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/unmark-order",
      summary: "Unmark comment conversation as order created",
      description:
        "Reverses `conversations.markOrder`. Unmarking a conversation that is not marked succeeds and changes nothing. Returns `orderMarkedAt: null`. Comment conversations only: any other conversation answers 422 `orderMarkNotSupported`.",
      tags: ["Conversations"],
    })
    .input(conversationIdPathParam)
    .output(orderMarkResponse)
    .errors(possibleErrorsOnMarkingOrder)
    .handler(async ({ context, input }) => {
      const conversation = await assertConversationAccessForCaller(
        context,
        input.id,
      )
      return await conversationService.applyOrderMark({
        workspaceId: context.workspace.id,
        conversation,
        marked: false,
      })
    }),

  read: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/read",
      summary: "Mark conversation as read",
      description:
        "Clears the unread indicator on a conversation for the workspace.",
      tags: ["Conversations"],
    })
    .input(conversationIdPathParam)
    .output(successResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      await assertConversationAccessForCaller(context, input.id)
      await conversationService.updateReadStatus({
        workspaceId,
        id: input.id,
        agentLastReadAt: new Date(),
      })
      return { success: true as const }
    }),

  // `unread`/`follow`/`unfollow` don't call `findByOrFail` at the handler
  // layer like their siblings above and below — they don't need to, since
  // `unreadConversation`/`followConversation`/`unfollowConversation` each
  // already call `findByOrFail` (or `findOrFail`) internally and 404 on an
  // unknown id. Keep it that way rather than adding a redundant check here.
  unread: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/unread",
      summary: "Mark conversation as unread",
      description:
        "Reverses `conversations.read`, flagging the conversation as unread again.",
      tags: ["Conversations"],
    })
    .input(conversationIdPathParam)
    .output(successResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await assertConversationAccessForCaller(context, input.id)
      await conversationService.markUnread({
        workspaceId: context.workspace.id,
        id: input.id,
      })
      return { success: true as const }
    }),

  follow: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/follow",
      summary: "Follow conversation",
      description:
        "Subscribes the calling actor to updates on a conversation. Use `conversations.unfollow` to reverse.",
      tags: ["Conversations"],
    })
    .input(conversationIdPathParam)
    .output(successResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await assertConversationAccessForCaller(context, input.id)
      await conversationService.setFollowed({
        workspaceId: context.workspace.id,
        id: input.id,
        followed: true,
        userId: context.member?.userId,
        triggerContext: {
          triggerSource: "api",
          triggerHandler: "followConversationAction",
          triggerType: "conversation_followed",
        },
      })
      return { success: true as const }
    }),

  unfollow: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/unfollow",
      summary: "Unfollow conversation",
      description:
        "Reverses `conversations.follow`, unsubscribing from conversation updates.",
      tags: ["Conversations"],
    })
    .input(conversationIdPathParam)
    .output(successResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await assertConversationAccessForCaller(context, input.id)
      await conversationService.setFollowed({
        workspaceId: context.workspace.id,
        id: input.id,
        followed: false,
        userId: context.member?.userId,
        triggerContext: {
          triggerSource: "api",
          triggerHandler: "unfollowConversationAction",
          triggerType: "conversation_unfollowed",
        },
      })
      return { success: true as const }
    }),

  enableBot: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/enable-bot",
      summary: "Re-enable bot for conversation",
      description:
        "Turns the bot back on for a conversation after it was handed off to a human with `conversations.disableBot`.",
      tags: ["Conversations"],
    })
    .input(conversationIdPathParam)
    .output(successResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      await assertConversationAccessForCaller(context, input.id)
      await conversationService.setBotEnabledByIds({
        workspaceId,
        ids: [input.id],
        botEnabled: true,
        userId: context.member?.userId,
        triggerContext: {
          triggerSource: "api",
          triggerHandler: "enableBotAction",
          triggerType: "conversation_transferred_to_bot",
        },
      })
      return { success: true as const }
    }),

  disableBot: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/disable-bot",
      summary: "Disable bot for conversation (hand off to human)",
      description:
        'Turns the bot off for a conversation so a human agent takes over. Pass `botPauseDuration` (`{ unit: "minutes" | "hours" | "days", amount }` or `{ unit: "forever" }`) to choose how long the bot stays off; without it the bot is paused for 24 hours (a pause that is already running is never shortened). Use `conversations.enableBot` to reverse.',
      tags: ["Conversations"],
    })
    .input(disableBotPublicRequest.and(conversationIdPathParam))
    .output(successResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      await assertConversationAccessForCaller(context, input.id)
      await conversationService.setBotEnabledByIds({
        workspaceId,
        ids: [input.id],
        botEnabled: false,
        botPauseReason: "manual",
        botPauseDuration: input.botPauseDuration,
        userId: context.member?.userId,
        triggerContext: {
          triggerSource: "api",
          triggerHandler: "disableBotAction",
          triggerType: "conversation_transferred_to_human",
        },
      })
      return { success: true as const }
    }),

  syncMessages: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/sync-messages",
      summary: "Sync conversation messages from channel",
      description:
        "Reads the conversation's Messenger and Instagram threads back from Meta and stores the messages that are missing (e.g. a webhook the server lost): the last 90 days, and at least the newest 100 messages of each thread. Runs inline and returns when done. Already stored messages are skipped, so calling it again is safe. A phone number or email found in the messages is saved on the contact only when the contact has none yet. Synced messages run no automation. A call within a minute of the last finished sync of the same inbox returns at once with `importedMessages: 0`. A second call while one is still running answers 409 `messageSyncInProgress`. An inbox whose channel is no longer connected is skipped; when none is left the call answers 404. Other channels answer 400.",
      tags: ["Conversations"],
    })
    .input(syncConversationMessagesPublicRequest)
    .output(syncConversationMessagesPublicResponse)
    .errors(possibleErrorsOnSyncingMessages)
    .handler(async ({ context, input }) => {
      const conversation = await assertConversationAccessForCaller(
        context,
        input.id,
      )
      return await resyncConversationMessages({
        workspaceId: context.workspace.id,
        conversation,
        contactInboxId: input.contactInboxId,
        depth: "history",
      })
    }),

  threadControl: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/thread-control",
      summary: "Control conversation thread",
      description:
        "Controls who owns a contact inbox's routing thread on channels that share a conversation with another app (e.g. WhatsApp with Meta AI or a partner): `take` it, `release` it, or `pass` it to another partner (`targetRole`, default: the escalation partner). `take` and `pass` accept a `metadata` note that is delivered verbatim to the receiving app. `sync` asks the channel who currently owns the thread and updates the stored state to match without changing anything at the channel (channels that cannot report an owner, like WhatsApp, leave it unchanged). Read `contactInboxes[].threadControlState` and `threadOwnerRole` with `conversations.get` first. A `take` the channel refuses returns `status: notEscalation` (HTTP 200) instead of an error. Every successful call returns the routing `snapshot`.",
      tags: ["Conversations"],
    })
    .input(threadControlPublicRequest)
    .output(threadControlPublicResponse)
    .errors(possibleErrorsOnThreadControl)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const conversation = await assertConversationAccessForCaller(
        context,
        input.id,
      )
      try {
        // `sync` goes through the same error mapping as the other actions,
        // so an unsupported channel or a channel failure is a declared 400.
        const snapshot =
          input.action === "sync"
            ? await syncConversationThreadOwner({
                workspaceId,
                conversation,
                contactInboxId: input.contactInboxId,
              })
            : await requestConversationThreadControl({
                workspaceId,
                conversation,
                contactInboxId: input.contactInboxId,
                action: input.action,
                targetRole: input.targetRole,
                metadata: input.metadata,
              })
        return { status: "applied" as const, snapshot }
      } catch (error) {
        if (error instanceof ChatbotXException && error.code === "notFound") {
          throw error
        }
        const refusal = mapThreadControlError(
          error,
          input.action,
          (key) => THREAD_CONTROL_ERROR_COPY[key],
        )
        return { status: refusal.status }
      }
    }),
}
