import { describe, expect, test } from "vitest"
import {
  composerContactInbox,
  isFailedReplyToReviewRoot,
  isReviewRootMessage,
  type ReviewThreadConversation,
  reviewComposerBlock,
} from "../src/features/conversations/lib/review-thread"
import type { ConversationReviewResource } from "../src/features/conversations/schema/resource"

const REVIEW_INBOX = "inbox-review"
const OTHER_INBOX = "inbox-other"

const review = (
  overrides: Partial<ConversationReviewResource> = {},
): ConversationReviewResource => ({
  id: "review-1",
  inboxId: REVIEW_INBOX,
  inboxConnected: true,
  provider: "facebook",
  recommendation: "positive",
  rating: null,
  text: "Great",
  reviewerName: "Ada",
  providerReviewKey: "page_1_review_1",
  isReviewerThread: true,
  detailsReceived: true,
  createdAt: new Date("2026-12-01T10:00:00Z"),
  providerCreatedAt: new Date("2026-11-30T10:00:00Z"),
  deletedAt: null,
  ...overrides,
})

type Inbox = { inboxId: string; channel: string }

// A contact that talks through two Messenger inboxes, the other one first.
const contactInboxes: Inbox[] = [
  { inboxId: OTHER_INBOX, channel: "messenger" },
  { inboxId: REVIEW_INBOX, channel: "messenger" },
]

const reviewThread = (
  overrides: Partial<ReviewThreadConversation<Inbox>> = {},
): ReviewThreadConversation<Inbox> => ({
  sourceId: "review:review-1",
  review: review(),
  contactInboxes,
  ...overrides,
})

describe("composerContactInbox", () => {
  test("a review thread of a contact with two inboxes sends through the review's inbox, not the first one", () => {
    expect(composerContactInbox(reviewThread())?.inboxId).toBe(REVIEW_INBOX)
  })

  test("every other conversation keeps the first contact inbox, whatever its review field says", () => {
    for (const sourceId of [null, "email:thread-1", "post-9"]) {
      expect(composerContactInbox(reviewThread({ sourceId }))?.inboxId).toBe(
        OTHER_INBOX,
      )
    }
  })

  test("a review thread without a contact inbox on the review's inbox has none (never another inbox's limits)", () => {
    expect(
      composerContactInbox(
        reviewThread({ contactInboxes: [contactInboxes[0]] }),
      ),
    ).toBeUndefined()
  })

  test("a review thread whose review is not known falls back to the first contact inbox", () => {
    expect(composerContactInbox(reviewThread({ review: null }))?.inboxId).toBe(
      OTHER_INBOX,
    )
  })
})

describe("reviewComposerBlock", () => {
  test("a review that can be replied to has no block", () => {
    expect(reviewComposerBlock(reviewThread())).toBeNull()
  })

  test.each<[string, Partial<ReviewThreadConversation<Inbox>>, string]>([
    [
      "the reviewer removed it",
      { review: review({ deletedAt: new Date("2026-12-02T00:00:00Z") }) },
      "deleted",
    ],
    [
      "its Page is disconnected",
      { review: review({ inboxConnected: false }) },
      "disconnected",
    ],
    ["the server no longer has it", { review: null }, "unavailable"],
    [
      "the row has not carried its review yet",
      { review: undefined },
      "loading",
    ],
    [
      "no contact inbox is on its inbox",
      { contactInboxes: [contactInboxes[0]] },
      "noContactInbox",
    ],
  ])("is refused when %s", (_name, overrides, expected) => {
    expect(reviewComposerBlock(reviewThread(overrides))).toBe(expected)
  })

  test("a removed review on a disconnected Page says it was removed", () => {
    expect(
      reviewComposerBlock(
        reviewThread({
          review: review({
            deletedAt: new Date("2026-12-02T00:00:00Z"),
            inboxConnected: false,
          }),
        }),
      ),
    ).toBe("deleted")
  })

  test("a conversation that is not a review thread is never blocked", () => {
    expect(
      reviewComposerBlock(reviewThread({ sourceId: null, review: null })),
    ).toBeNull()
  })
})

describe("the review message and a failed reply to it", () => {
  const root = {
    id: "m-root",
    messageType: "incoming",
    sourceId: "page_1_review_1",
  }
  const comment = {
    id: "m-comment",
    messageType: "incoming",
    sourceId: "comment-7",
  }
  const messages = [root, comment]

  test("only the incoming message with the review's key is the review itself", () => {
    expect(isReviewRootMessage(root, review())).toBe(true)
    expect(isReviewRootMessage(comment, review())).toBe(false)
    expect(
      isReviewRootMessage({ ...root, messageType: "outgoing" }, review()),
    ).toBe(false)
    expect(isReviewRootMessage(root, null)).toBe(false)
  })

  test("a failed reply whose parent is the review message gets the note", () => {
    expect(
      isFailedReplyToReviewRoot(
        {
          messageType: "outgoing",
          sendError: "(#10) denied",
          parentId: "m-root",
        },
        messages,
        review(),
      ),
    ).toBe(true)
  })

  test.each([
    ["a reply to a comment", { parentId: "m-comment", sendError: "boom" }],
    ["a reply that did not fail", { parentId: "m-root", sendError: null }],
    ["a message with no parent", { parentId: null, sendError: "boom" }],
    ["a parent that is not loaded", { parentId: "m-gone", sendError: "boom" }],
  ])("%s gets no note", (_name, fields) => {
    expect(
      isFailedReplyToReviewRoot(
        { messageType: "outgoing", ...fields },
        messages,
        review(),
      ),
    ).toBe(false)
  })

  test("a customer's message is never a failed reply", () => {
    expect(
      isFailedReplyToReviewRoot(
        { messageType: "incoming", sendError: "boom", parentId: "m-root" },
        messages,
        review(),
      ),
    ).toBe(false)
  })

  test("without a review there is nothing to compare with", () => {
    expect(
      isFailedReplyToReviewRoot(
        { messageType: "outgoing", sendError: "boom", parentId: "m-root" },
        messages,
        null,
      ),
    ).toBe(false)
  })
})
