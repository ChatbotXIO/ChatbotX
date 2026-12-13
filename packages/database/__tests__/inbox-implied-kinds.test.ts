import { describe, expect, test } from "vitest"
import { impliedInboxKinds } from "../src/partials"

describe("impliedInboxKinds", () => {
  test("no filter implies no kind", () => {
    expect([...impliedInboxKinds({})]).toEqual([])
    expect([...impliedInboxKinds({ postIds: [], adIds: [] })]).toEqual([])
  })

  test.each([
    ["postIds", { postIds: ["1"] }, "comment"],
    ["excludePostIds", { excludePostIds: ["1"] }, "comment"],
    ["commentThread", { postSourceMode: "commentThread" }, "comment"],
    ["orderMarked=false", { orderMarked: false }, "comment"],
    ["privateReplyStatus", { privateReplyStatus: "sent" }, "comment"],
    ["postLiveState", { postLiveState: "live" }, "comment"],
    ["aiState", { aiState: "paused" }, "direct"],
    ["providerAiState", { providerAiState: "handling" }, "direct"],
    ["adProviders", { adProviders: ["meta"] }, "direct"],
    ["websiteUrls", { websiteUrls: ["https://a.test/"] }, "direct"],
    ["resolved sources", { sources: [{}] }, "direct"],
    ["recommendation", { recommendation: "unknown" }, "review"],
  ] as const)("%s implies %s", (_label, filters, kind) => {
    expect([...impliedInboxKinds(filters)]).toEqual([kind])
  })

  test("postIds read as a source filter of the private-reply mode are direct, not comment", () => {
    expect([
      ...impliedInboxKinds({
        postSourceMode: "privateReplyDm",
        postIds: ["1"],
      }),
    ]).toEqual(["direct"])
  })

  test("conflicting filters imply every kind, strongest first", () => {
    expect([
      ...impliedInboxKinds({
        aiState: "paused",
        postIds: ["1"],
        recommendation: "positive",
      }),
    ]).toEqual(["review", "comment", "direct"])
  })
})
