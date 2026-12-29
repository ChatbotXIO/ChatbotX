import { MAX_CONTENT_SET_NAME_LENGTH } from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import { createBroadcastPublicRequest } from "@/features/broadcasts/schema/public"

describe("createBroadcastPublicRequest contentSets", () => {
  const parse = (name: string) =>
    createBroadcastPublicRequest.safeParse({
      name: "b",
      channel: "messenger",
      subaction: "messengerTemplateMessage",
      schedulesType: "now",
      schedulesAt: null,
      contactFilter: { operator: "and", conditions: [] },
      contentSets: [{ templateName: "promo", language: "vi", setName: name }],
    })

  test("rejects a set name longer than a stored one can be", () => {
    const result = parse("x".repeat(MAX_CONTENT_SET_NAME_LENGTH + 1))

    expect(
      result.error?.issues.some(
        (issue) =>
          issue.path[0] === "contentSets" &&
          issue.path[1] === 0 &&
          issue.path[2] === "setName",
      ),
    ).toBe(true)
  })

  test("accepts a set name of the longest length", () => {
    const result = parse("x".repeat(MAX_CONTENT_SET_NAME_LENGTH))

    expect(
      result.error?.issues.some((issue) => issue.path[0] === "contentSets"),
    ).toBeFalsy()
  })
})
