import { describe, expect, test } from "vitest"
import {
  conversationKindOfSource,
  reviewConversationSourceId,
  reviewIdOfConversationSource,
} from "../src/conversation"

describe("conversationKindOfSource", () => {
  test.each([
    [null, "direct"],
    [undefined, "direct"],
    ["email:<thread@example.com>", "direct"],
    ["review:11640681410281472", "review"],
    ["review:abc", "review"],
    ["123_456", "comment"],
    ["789", "comment"],
    ["business:1", "comment"],
    // Look-alikes: the prefixes are exact, case-sensitive and anchored.
    ["Review:1", "comment"],
    [" review:1", "comment"],
    ["reviewer:1", "comment"],
    ["email", "comment"],
    ["Email:x", "comment"],
    ["123:456", "comment"],
    ["review:01", "review"],
    ["review:1\n", "review"],
  ] as const)("%s is %s", (sourceId, kind) => {
    expect(conversationKindOfSource(sourceId)).toBe(kind)
  })
})

describe("reviewIdOfConversationSource", () => {
  test("round trips the id of a review source", () => {
    expect(
      reviewIdOfConversationSource(
        reviewConversationSourceId("11640681410281472"),
      ),
    ).toBe("11640681410281472")
  })

  test.each([
    "review:9223372036854775807",
  ])("accepts the largest bigint %s", (sourceId) => {
    expect(reviewIdOfConversationSource(sourceId)).toBe("9223372036854775807")
  })

  test.each([
    null,
    undefined,
    "email:x",
    "123_456",
    "review:abc",
    "review:0",
    "review:9223372036854775808",
    "review:99999999999999999999",
    "Review:1",
    " review:1",
    "reviewer:1",
    "review:01",
    "review:1\n",
    "email",
    "123:456",
  ])("answers null for %s", (sourceId) => {
    expect(reviewIdOfConversationSource(sourceId)).toBeNull()
  })
})
