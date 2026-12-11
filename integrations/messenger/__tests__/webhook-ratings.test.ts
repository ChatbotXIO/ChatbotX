import { beforeEach, describe, expect, test, vi } from "vitest"
import { webhookHandler } from "../src/handlers/webhook"
import { logger } from "../src/lib/logger"
import { hmacSha256Hex } from "../src/lib/webhook"

const PAGE_ID = "page-id"
const CLIENT_SECRET = "webhook-secret"
const CREATED = 1_783_674_105

const dispatch = async (value: unknown, field = "ratings") => {
  const body = JSON.stringify({
    object: "page",
    entry: [
      {
        id: PAGE_ID,
        time: CREATED,
        changes: [{ field, value }],
      },
    ],
  })
  const signature = await hmacSha256Hex(CLIENT_SECRET, body)
  const add = vi.fn()

  await webhookHandler({
    config: { clientSecret: CLIENT_SECRET },
    req: new Request("https://example.test/webhook", {
      method: "POST",
      body,
      headers: { "x-hub-signature-256": `sha256=${signature}` },
    }),
    queue: { add },
  } as never)

  return add
}

const commentAdd = (overrides: Record<string, unknown> = {}) => ({
  verb: "add",
  comment_id: "story_c1",
  post_id: "story",
  sender_id: "commenter-1",
  sender_name: "Commenter",
  created_time: CREATED,
  message: "hello",
  ...overrides,
})

const reviewAdd = (overrides: Record<string, unknown> = {}) => ({
  verb: "add",
  post_id: "story",
  reviewer_id: "reviewer-1",
  reviewer_name: "Rita",
  rating: 5,
  recommendation_type: "positive",
  review_text: "Great",
  created_time: CREATED,
  ...overrides,
})

const logged = (event: string) =>
  vi
    .mocked(logger.warn)
    .mock.calls.concat(vi.mocked(logger.info).mock.calls)
    .filter(([fields]) => (fields as { event?: string }).event === event)

beforeEach(() => {
  vi.spyOn(logger, "info").mockImplementation(() => undefined)
  vi.spyOn(logger, "warn").mockImplementation(() => undefined)
})

describe("ratings webhook: comment family", () => {
  test("an add becomes an incomingComment marked as a review comment", async () => {
    const add = await dispatch(commentAdd({ parent_id: "story" }))

    expect(add).toHaveBeenCalledExactlyOnceWith("incomingComment", {
      type: "incomingComment",
      data: {
        integrationType: "messenger",
        integrationIdentifier: PAGE_ID,
        commentData: {
          commentId: "story_c1",
          postId: "story",
          parentId: "story",
          fromId: "commenter-1",
          fromName: "Commenter",
          message: "hello",
          createdTime: CREATED,
          anchor: "review",
        },
      },
    })
  })

  test("created_time may be an ISO string and is normalised to seconds", async () => {
    const add = await dispatch(
      commentAdd({ created_time: "2026-07-10T01:21:45.000Z" }),
    )

    expect(add.mock.calls[0]?.[1].data.commentData.createdTime).toBe(
      Date.parse("2026-07-10T01:21:45.000Z") / 1000,
    )
  })

  test.each([
    ["post_id", { post_id: undefined }],
    ["sender_id", { sender_id: undefined }],
    ["created_time", { created_time: undefined }],
    ["an unparsable created_time", { created_time: "yesterday" }],
    ["an oversized id", { comment_id: "x".repeat(10_000) }],
    ["a non-string id", { comment_id: { $gt: "" } }],
  ])("an add with a bad %s is dropped, never read as another family", async (_n, bad) => {
    const add = await dispatch(commentAdd(bad))

    expect(add).not.toHaveBeenCalled()
    expect(logged("reviewWebhookSkipped")).toHaveLength(1)
  })

  test("the Page's own add and edit are dropped", async () => {
    expect(
      await dispatch(commentAdd({ sender_id: PAGE_ID })),
    ).not.toHaveBeenCalled()
    expect(
      await dispatch({
        verb: "edited",
        comment_id: "story_c1",
        sender_id: PAGE_ID,
      }),
    ).not.toHaveBeenCalled()
  })

  test.each([
    "edit",
    "edited",
    "update",
  ])("a %s becomes updateIncomingComment with the ratings origin", async (verb) => {
    const add = await dispatch({
      verb,
      comment_id: "story_c1",
      sender_id: "commenter-1",
      message: "new",
    })

    expect(add).toHaveBeenCalledExactlyOnceWith("updateIncomingComment", {
      type: "updateIncomingComment",
      data: {
        integrationType: "messenger",
        integrationIdentifier: PAGE_ID,
        commentId: "story_c1",
        newText: "new",
        origin: "ratings",
      },
    })
  })

  test("an edit without a message clears the text, as the feed branch does", async () => {
    const add = await dispatch({
      verb: "edited",
      comment_id: "c",
      sender_id: "commenter-1",
    })

    expect(add.mock.calls[0]?.[1].data.newText).toBe("")
  })

  test("an edit without sender_id is dropped, not applied", async () => {
    const add = await dispatch({
      verb: "edited",
      comment_id: "c",
      message: "x",
    })

    expect(add).not.toHaveBeenCalled()
  })

  test.each([
    "remove",
    "delete",
  ])("a %s needs only comment_id, from anyone including the Page", async (verb) => {
    const add = await dispatch({ verb, comment_id: "story_c1" })

    expect(add).toHaveBeenCalledExactlyOnceWith("deleteIncomingComment", {
      type: "deleteIncomingComment",
      data: {
        integrationType: "messenger",
        integrationIdentifier: PAGE_ID,
        commentId: "story_c1",
        origin: "ratings",
      },
    })
  })

  test.each([
    "hide",
    "unhide",
    "block",
    "follow",
  ])("%s is skipped", async (verb) => {
    const add = await dispatch({ verb, comment_id: "story_c1" })

    expect(add).not.toHaveBeenCalled()
    expect(logged("reviewWebhookShape")).toHaveLength(1)
  })
})

describe("ratings webhook: review family", () => {
  test("an add keeps only the keys present, with the recommendation validated", async () => {
    const add = await dispatch(reviewAdd())

    expect(add).toHaveBeenCalledExactlyOnceWith("incomingReview", {
      type: "incomingReview",
      data: {
        integrationType: "messenger",
        integrationIdentifier: PAGE_ID,
        review: {
          providerReviewKey: "story",
          action: "add",
          fields: {
            reviewerExternalId: "reviewer-1",
            reviewerName: "Rita",
            rating: 5,
            recommendation: "positive",
            text: "Great",
            createdTime: CREATED,
          },
        },
      },
    })
  })

  test("an edit without text omits the key; an explicit null text is kept as null", async () => {
    const withoutText = await dispatch({
      verb: "edited",
      post_id: "story",
      rating: 4,
    })
    const nullText = await dispatch({
      verb: "update",
      post_id: "story",
      review_text: null,
    })

    expect(withoutText.mock.calls[0]?.[1].data.review).toEqual({
      providerReviewKey: "story",
      action: "edit",
      fields: { rating: 4 },
    })
    const fields = nullText.mock.calls[0]?.[1].data.review.fields
    expect(fields).toEqual({ text: null })
    expect("text" in fields).toBe(true)
  })

  test("an add without reviewer_id is routed (the worker decides what it means)", async () => {
    const add = await dispatch(reviewAdd({ reviewer_id: undefined }))

    expect(add.mock.calls[0]?.[1].data.review.fields).not.toHaveProperty(
      "reviewerExternalId",
    )
  })

  test("an unknown recommendation_type is treated as absent and logged", async () => {
    const add = await dispatch(reviewAdd({ recommendation_type: "maybe" }))

    expect(add.mock.calls[0]?.[1].data.review.fields).not.toHaveProperty(
      "recommendation",
    )
    expect(logged("reviewRecommendationIgnored")).toHaveLength(1)
  })

  test.each([
    ["a rating of 0", { rating: 0 }],
    ["a rating of 6", { rating: 6 }],
    ["a fractional rating", { rating: 4.5 }],
    ["an unparsable created_time", { created_time: "soon" }],
    ["a missing post_id", { post_id: undefined }],
  ])("%s is dropped", async (_n, bad) => {
    const add = await dispatch(reviewAdd(bad))

    expect(add).not.toHaveBeenCalled()
    expect(logged("reviewWebhookSkipped")).toHaveLength(1)
  })

  test("a review the Page authored is dropped", async () => {
    expect(
      await dispatch(reviewAdd({ reviewer_id: PAGE_ID })),
    ).not.toHaveBeenCalled()
  })

  test.each(["remove", "delete"])("a %s needs only post_id", async (verb) => {
    const add = await dispatch({ verb, post_id: "story" })

    expect(add).toHaveBeenCalledExactlyOnceWith("incomingReview", {
      type: "incomingReview",
      data: {
        integrationType: "messenger",
        integrationIdentifier: PAGE_ID,
        review: { providerReviewKey: "story", action: "remove" },
      },
    })
  })

  test("an unknown verb is skipped with one shape log", async () => {
    expect(
      await dispatch({ verb: "hide", post_id: "story" }),
    ).not.toHaveBeenCalled()
    expect(logged("reviewWebhookShape")).toHaveLength(1)
  })
})

describe("ratings webhook: routing and logging", () => {
  test("a reaction (any verb) is logged and skipped", async () => {
    const add = await dispatch({
      verb: "add",
      reaction_type: "like",
      post_id: "story",
      sender_id: "x",
    })

    expect(add).not.toHaveBeenCalled()
    expect(logged("reviewReaction")).toHaveLength(1)
  })

  test("a comment_id payload that fails its schema never reaches the review family", async () => {
    const add = await dispatch({
      verb: "add",
      comment_id: "c",
      post_id: "story",
    })

    expect(add).not.toHaveBeenCalled()
  })

  test.each([
    ["no verb", { post_id: "story" }],
    ["a non-object", "text"],
    ["null", null],
    ["an array", []],
  ])("%s is dropped", async (_n, value) => {
    expect(await dispatch(value)).not.toHaveBeenCalled()
  })

  test("logs carry only documented key names, never text or names", async () => {
    await dispatch({
      ...reviewAdd({
        review_text: "SECRET TEXT",
        reviewer_name: "SECRET NAME",
      }),
      __proto__: { polluted: true },
      attacker_key: "SECRET KEY",
    })

    const serialized = JSON.stringify([
      ...vi.mocked(logger.info).mock.calls,
      ...vi.mocked(logger.warn).mock.calls,
    ])
    expect(serialized).not.toContain("SECRET")
    expect(logged("reviewWebhookShape")[0]?.[0]).toMatchObject({
      pageId: PAGE_ID,
      family: "review",
      verb: "add",
    })
  })

  test("a feed change is unaffected", async () => {
    const add = await dispatch(
      {
        item: "comment",
        verb: "add",
        comment_id: "story_c1",
        post_id: "story",
        from: { id: "commenter-1" },
        created_time: CREATED,
      },
      "feed",
    )

    const [, job] = add.mock.calls[0] ?? []
    expect(job.data.commentData).not.toHaveProperty("anchor")
  })
})
