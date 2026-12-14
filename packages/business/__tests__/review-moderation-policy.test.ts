// @vitest-environment node
import { describe, expect, test } from "vitest"
import { reviewModerationDecision } from "../src/review/moderation-policy"

describe("reviewModerationDecision", () => {
  test.each([
    ["delete", "outgoing", { outcome: "allow" }],
    ["edit", "outgoing", { outcome: "allow" }],
    ["delete", "incoming", { outcome: "allowUnlessReviewRoot" }],
    ["delete", "activity", { outcome: "allowUnlessReviewRoot" }],
    ["delete", undefined, { outcome: "allowUnlessReviewRoot" }],
    ["changeState", "incoming", { outcome: "allowUnlessReviewRoot" }],
    ["edit", "incoming", { outcome: "refuse", reason: "incomingMessage" }],
    ["edit", "activity", { outcome: "refuse", reason: "incomingMessage" }],
    [
      "changeState",
      "outgoing",
      { outcome: "refuse", reason: "notAnIncomingComment" },
    ],
    [
      "changeState",
      "activity",
      { outcome: "refuse", reason: "notAnIncomingComment" },
    ],
    [
      "changeState",
      undefined,
      { outcome: "refuse", reason: "notAnIncomingComment" },
    ],
  ] as const)("%s of a %s message is %j", (operation, messageType, decision) => {
    expect(reviewModerationDecision({ operation, messageType })).toEqual(
      decision,
    )
  })
})
