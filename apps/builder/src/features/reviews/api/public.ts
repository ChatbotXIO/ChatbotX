import { type messageService, reviewService } from "@chatbotx.io/business"
import { notFoundException } from "@chatbotx.io/business/errors"
import { isPositiveBigint } from "@chatbotx.io/database/partials"
import { isValidPostgresTimestampWithOffset } from "@chatbotx.io/utils/postgres-timestamp"
import { z } from "zod"
import { messageResourceWithRelations } from "@/features/messages/schema/resource"
import { sendOutgoing } from "@/features/translation/lib/send-outgoing"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingWithCursor,
  possibleErrorsOnReplyingToReview,
} from "@/lib/orpc/orpc-error-helper"
import { decodeCursor, encodeCursor } from "@/lib/pagination"
import { invalidCursorException } from "@/lib/pagination/cursor-validation"
import {
  conversationScopeForCaller,
  resolveSenderForCaller,
} from "@/lib/public-api/member-scope"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { toReviewResource } from "../lib/to-review-resource"
import {
  listReviewsRequest,
  listReviewsResponse,
  replyToReviewRequest,
  reviewIdParam,
} from "../schema/public"
import { reviewResource } from "../schema/resource"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("inbox")

const tags = ["Reviews"]

/** What `createOutgoing` takes; the reply below is checked against it (`satisfies`). */
type ReviewReplyInput = Parameters<
  typeof messageService.createOutgoing
>[0]["input"]

/** The text the repository emits for `createdAt`: UTC, to the microsecond (`to_char … 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`). */
const REVIEW_CURSOR_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/

/**
 * `createdAt` to the microsecond (text, never a `Date`, which holds
 * milliseconds) and the id. Both reach SQL as `::timestamptz` and a bigint, so
 * only a real instant of that exact form and an id in the bigint range pass: a
 * forged cursor is a 400, never a database error.
 */
const reviewListCursorSchema = z.object({
  createdAt: z
    .string()
    .regex(REVIEW_CURSOR_TIMESTAMP)
    .refine(isValidPostgresTimestampWithOffset),
  id: z.string().refine(isPositiveBigint),
})

export const reviewsPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/reviews",
      summary: "List reviews",
      description:
        "Lists the recommendations (reviews) people left on your connected Facebook pages, newest first seen first, cursor-paginated. Only reviews received while the page is subscribed to review events appear; older ones are not imported, and a review first seen through a comment shows `detailsReceived: false`. Each review carries the reviewer's own conversation (`conversationId`, read it with `conversations.get`) and the number of review conversations it has; the people who commented under a review each have their own conversation, found with `conversations.list` and `kind=review`. Filter by `inboxIds`, `recommendation`, `includeDeleted` or the time the review was first seen (`from`, `to`). A member limited to assigned conversations sees the reviews that have a conversation assigned to them or their teams.",
      tags,
    })
    .input(listReviewsRequest)
    .output(listReviewsResponse)
    .errors(possibleErrorsOnListingWithCursor)
    .handler(async ({ context, input }) => {
      const cursor = input.cursor
        ? decodeCursor(input.cursor, reviewListCursorSchema)
        : null
      if (input.cursor && !cursor) {
        throw invalidCursorException()
      }
      const result = await reviewService.list({
        workspaceId: context.workspace.id,
        inboxIds: input.inboxIds,
        recommendation: input.recommendation,
        includeDeleted: input.includeDeleted,
        from: input.from,
        to: input.to,
        limit: input.limit,
        cursor: cursor ?? undefined,
        scope: await conversationScopeForCaller(context),
      })
      return {
        data: result.data.map(toReviewResource),
        nextCursor: result.nextCursor ? encodeCursor(result.nextCursor) : null,
      }
    }),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/reviews/{id}",
      summary: "Get review",
      description:
        "Returns one review with its reviewer, recommendation, text and the conversations it opened. When the reviewer removes a review, its text is cleared here and the review message and the replies directly under it are marked deleted; other people's comment threads on the review, and replies to replies, are kept.",
      tags,
    })
    .input(reviewIdParam)
    .output(reviewResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const review = await reviewService.get({
        workspaceId: context.workspace.id,
        id: input.id,
        scope: await conversationScopeForCaller(context),
      })
      if (!review) {
        throw notFoundException("Review not found")
      }
      return toReviewResource(review)
    }),

  reply: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/reviews/{id}/reply",
      summary: "Reply to review",
      description:
        "Replies publicly to the review itself, as a comment under it. Send `text`, one image (`mediaLibraryFileId`, a media library file that must be an image: anything else is 422) or both. Queued: follow the returned message with `messages.get`. A failed reply behaves like any comment reply: a temporary rate limit is retried, other refusals are not, and a reply rejected for a workspace-token send is removed and written to the Error Log (`errorLogs.list`). Facebook may refuse a reply to the review itself; the refusal shows in the Error Log. Answers 409 `reviewUnavailable` (`data.reason`: `deleted`, `inboxDisconnected`, `detailsNotReceived` when only comments under the review were seen, `rootNotFound` when there is no review message you can reply to). To reply to a comment under the review, use `messages.create` on that comment's conversation with `replyToMessageId` and `replyToMessageCreatedAt`.",
      successStatus: 201,
      tags,
    })
    .input(replyToReviewRequest)
    .output(messageResourceWithRelations.nullable())
    .errors(possibleErrorsOnReplyingToReview)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const { conversation, contactInbox, root } =
        await reviewService.prepareReply({
          workspaceId,
          id: input.id,
          scope: await conversationScopeForCaller(context),
        })
      const user = resolveSenderForCaller(context)
      // `sendOutgoing` constrains its input to `{ translate?, editedTranslation? }`,
      // a weak type: an object sharing none of those keys is refused. The
      // composer and `messages.create` pass the request, which has `translate`;
      // this reply names it too (`false`: a plain send, no translation), so the
      // type is inferred from the object and `Omit<…, "translate" | …>` is what
      // reaches `createOutgoing`, with the reply target in it. `satisfies`
      // checks the keys and value types against `createOutgoing`'s input
      // without annotating `reply`, which would drop `translate` from its type
      // and bring the weak-type error back.
      const reply = {
        ...(input.text !== undefined && { text: input.text }),
        ...(input.mediaLibraryFileId !== undefined && {
          mediaFileId: input.mediaLibraryFileId,
        }),
        replyToMessageId: root.id,
        replyToMessageCreatedAt: root.createdAt,
        translate: false,
      } satisfies ReviewReplyInput & { translate: false }
      return await sendOutgoing({
        workspaceId,
        conversation,
        contactInbox,
        input: reply,
        ...(user && { user }),
        sendFrom: "api",
      })
    }),
}
