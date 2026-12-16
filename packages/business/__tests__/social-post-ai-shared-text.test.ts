import { describe, expect, test } from "vitest"
import { followSharedText } from "../src/social-post-ai/variant-targets"

describe("the text an AI draft stores", () => {
  test("pages with the same words follow the shared text, so an edit of it reaches them", () => {
    expect(
      followSharedText({
        targets: [
          { destinationId: "d1", text: "Hello" },
          { destinationId: "d2", text: "Hello" },
        ],
        text: "Another wording",
      }),
    ).toEqual({
      targets: [{ destinationId: "d1" }, { destinationId: "d2" }],
      text: "Hello",
    })
  })

  test("a page written for another network keeps its own words", () => {
    expect(
      followSharedText({
        targets: [
          { destinationId: "fb", text: "Long" },
          { destinationId: "ig", text: "Short" },
        ],
        text: "Long",
      }),
    ).toEqual({
      targets: [
        { destinationId: "fb" },
        { destinationId: "ig", text: "Short" },
      ],
      text: "Long",
    })
  })

  test("a thread keeps its own first post; the joined text is the shared one", () => {
    const parts = [{ text: "Two" }]
    expect(
      followSharedText({
        targets: [
          { destinationId: "th", parts, text: "One" },
          { destinationId: "fb", text: "One\n\nTwo" },
        ],
        text: "One\n\nTwo",
      }),
    ).toEqual({
      targets: [
        { destinationId: "th", parts, text: "One" },
        { destinationId: "fb" },
      ],
      text: "One\n\nTwo",
    })
  })
})
