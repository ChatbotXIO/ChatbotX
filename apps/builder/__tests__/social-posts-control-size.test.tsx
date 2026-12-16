// @vitest-environment jsdom

import { act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, test } from "vitest"
import {
  optionChipClass,
  TOUCH_HEIGHT,
} from "../src/features/social-posts/lib/segment-styles"
import { AiChip } from "../src/features/social-posts-ai/components/ai-chip"

describe("one control size in the Posts area", () => {
  test("a chip keeps the same size and border whether chosen or not, and grows only for touch", () => {
    for (const isActive of [true, false]) {
      const classes = optionChipClass(isActive).split(" ")

      expect(classes).toEqual(
        expect.arrayContaining([
          "h-8",
          "rounded-md",
          "text-sm",
          "border",
          TOUCH_HEIGHT,
        ]),
      )
    }
  })

  test("an AI chip is a small button like the chips beside it, not a taller pill", async () => {
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)

    await act(() =>
      root.render(
        <AiChip icon onClick={() => undefined}>
          Write it better
        </AiChip>,
      ),
    )

    const classes = container.querySelector("button")?.className ?? ""
    expect(classes).toContain("h-8")
    expect(classes).toContain("rounded-md")
    expect(classes).toContain(TOUCH_HEIGHT)
    expect(classes).not.toContain("rounded-full")
    expect(classes).not.toContain("min-h-11 ")
    await act(() => root.unmount())
    container.remove()
  })
})
