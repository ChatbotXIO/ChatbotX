// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { FeedAiTextModeField } from "../src/features/social-post-feeds/components/feed-ai-text-mode-field"
import {
  draftOfFeed,
  EMPTY_FEED_DRAFT,
  type Feed,
} from "../src/features/social-post-feeds/lib/feed-draft"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("feed AI text mode", () => {
  test("offers shared and per network, with the cost next to per network", () => {
    const onChange = vi.fn()
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <FeedAiTextModeField onChange={onChange} value="shared" />
        </NextIntlClientProvider>,
      )
    })
    const radios = Array.from(
      container.querySelectorAll<HTMLInputElement>("input[type=radio]"),
    )

    act(() => radios[1]?.click())

    expect(radios[0]?.checked).toBe(true)
    expect(container.textContent).toContain(
      "At most one AI call per network for each post",
    )
    expect(onChange).toHaveBeenCalledWith("perNetwork")
  })

  test("a new feed is shared; a saved feed keeps its mode", () => {
    expect(EMPTY_FEED_DRAFT.aiTextMode).toBe("shared")
    expect(draftOfFeed({ aiTextMode: "perNetwork" } as Feed).aiTextMode).toBe(
      "perNetwork",
    )
  })
})
