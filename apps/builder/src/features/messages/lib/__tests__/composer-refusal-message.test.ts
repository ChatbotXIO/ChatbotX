import { describe, expect, test } from "vitest"
import { rulesRefusalMessage } from "../composer-refusal-message"

describe("rulesRefusalMessage fileTooLarge", () => {
  test.each<[number, string]>([
    [1_000_000, "1 MB"],
    [50 * 1024 * 1024, "50 MB"],
  ])("a %d byte limit reads %s", (maxBytes, limit) => {
    const message = rulesRefusalMessage(
      { reason: "fileTooLarge", fileName: "a.png", maxBytes },
      "Zalo",
    )
    expect(message.values.limit).toBe(limit)
  })
})
