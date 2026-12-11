import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  ensureForComment: vi.fn(),
  findByKey: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  reviewRepository: {
    ensureForComment: mocks.ensureForComment,
    findByKey: mocks.findByKey,
  },
}))

const { reviewService } = await import("../src/review/service")

const inbox = { id: "5", workspaceId: "11", channel: "messenger" } as const
const review = { id: "77", providerReviewKey: "page_story", deletedAt: null }
const identity = {
  inboxId: "5",
  providerReviewKey: "page_story",
  workspaceId: "11",
}

const setSwitch = (enabled: string | undefined, ids?: string) => {
  for (const [key, value] of [
    ["REVIEW_INGESTION_ENABLED", enabled],
    ["REVIEW_INGESTION_WORKSPACE_IDS", ids],
  ] as const) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
}

describe("reviewService.isAdmitted", () => {
  afterEach(() => {
    setSwitch(undefined, undefined)
  })

  test.each([
    ["the switch is unset", undefined, undefined, false],
    ["the switch is off", "false", "", false],
    ["on with an empty allowlist", "true", "", true],
    ["on and the workspace is allowlisted", "true", "3, 11 ,4", true],
    ["on and the workspace is not allowlisted", "true", "3,4", false],
    ["off, even when allowlisted", "false", "11", false],
  ])("%s", (_name, enabled, ids, expected) => {
    setSwitch(enabled, ids)
    expect(reviewService.isAdmitted("11")).toBe(expected)
  })
})

describe("reviewService.findCommentAnchor", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    setSwitch("true", "")
  })
  afterEach(() => {
    setSwitch(undefined, undefined)
  })

  const find = (viaReviewField: boolean, channel: string = inbox.channel) =>
    reviewService.findCommentAnchor({
      inbox: { ...inbox, channel },
      externalPostId: "page_story",
      viaReviewField,
    })

  test("a channel without reviews is a post comment and runs no query", async () => {
    expect(await find(false, "instagram")).toEqual({ kind: "post" })
    expect(await find(true, "instagram")).toEqual({ kind: "post" })
    expect(mocks.findByKey).not.toHaveBeenCalled()
  })

  test("an unknown channel string is a post comment, runs no query and does not throw", async () => {
    expect(await find(false, "not-a-channel")).toEqual({
      kind: "post",
    })
    expect(await find(true, "not-a-channel")).toEqual({
      kind: "post",
    })
    expect(mocks.findByKey).not.toHaveBeenCalled()
  })

  test("a workspace that is not admitted: feed is a post comment without a lookup, ratings is dropped", async () => {
    setSwitch("false", "")

    expect(await find(false)).toEqual({ kind: "post" })
    expect(await find(true)).toEqual({
      kind: "dropped",
      reason: "reviewEventNotAdmitted",
    })
    expect(mocks.findByKey).not.toHaveBeenCalled()
    expect(mocks.ensureForComment).not.toHaveBeenCalled()
  })

  test("a feed comment on a known review takes the review anchor", async () => {
    mocks.findByKey.mockResolvedValue(review)

    expect(await find(false)).toEqual({ kind: "review", review })
    expect(mocks.findByKey).toHaveBeenCalledWith(identity)
  })

  test("a feed comment on an unknown post stays a post comment and creates nothing", async () => {
    mocks.findByKey.mockResolvedValue(null)

    expect(await find(false)).toEqual({ kind: "post" })
    expect(mocks.ensureForComment).not.toHaveBeenCalled()
  })

  test("a ratings comment on an unknown review creates the row", async () => {
    mocks.findByKey.mockResolvedValue(null)
    mocks.ensureForComment.mockResolvedValue(review)

    expect(await find(true)).toEqual({ kind: "review", review })
    expect(mocks.ensureForComment).toHaveBeenCalledWith({
      ...identity,
      provider: "facebook",
    })
  })

  test("a ratings comment whose row cannot be read or created is dropped", async () => {
    mocks.findByKey.mockResolvedValue(null)
    mocks.ensureForComment.mockResolvedValue(null)

    expect(await find(true)).toEqual({
      kind: "dropped",
      reason: "reviewUnavailable",
    })
  })

  test.each([
    false,
    true,
  ])("a deleted review drops the comment (ratings: %s)", async (viaReviewField) => {
    mocks.findByKey.mockResolvedValue({ ...review, deletedAt: new Date() })

    expect(await find(viaReviewField)).toEqual({
      kind: "dropped",
      reason: "reviewCommentOnDeletedReview",
    })
  })
})
