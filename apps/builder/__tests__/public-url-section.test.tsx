// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { PublicUrlSection } from "@/components/public-url-section"
import messages from "../messages/en.json"

const copy = vi.fn(async () => true)
vi.mock("usehooks-ts", () => ({ useCopyToClipboard: () => [null, copy] }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

describe("PublicUrlSection", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    copy.mockClear()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (fullUrl?: string) =>
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <PublicUrlSection
            fullUrl={fullUrl}
            hint="Hint."
            label="Public URL"
            publicUrl="https://cbx.to/mg/{{minigame_code:1}}"
          />
        </NextIntlClientProvider>,
      )
    })

  const inputs = () =>
    Array.from(container.querySelectorAll("input"), (input) => input.value)

  test("with a full link, offers the short and the full link, each copied on its own", () => {
    render(
      "https://app.test/minigames?minigameId=1&token={{minigame_play_token}}",
    )
    expect(inputs()).toEqual([
      "https://cbx.to/mg/{{minigame_code:1}}",
      "https://app.test/minigames?minigameId=1&token={{minigame_play_token}}",
    ])
    const fullButton = container.querySelector(
      'button[aria-label="Copy full link"]',
    ) as HTMLButtonElement
    act(() => {
      fullButton.click()
    })
    expect(copy).toHaveBeenCalledWith(
      "https://app.test/minigames?minigameId=1&token={{minigame_play_token}}",
    )
    expect(container.textContent).toContain("Short link")
    expect(container.textContent).toContain("Full link")
  })

  test("without one, shows the single link as before", () => {
    render()
    expect(inputs()).toEqual(["https://cbx.to/mg/{{minigame_code:1}}"])
    expect(
      container.querySelector('button[aria-label="Copy URL"]'),
    ).not.toBeNull()
  })
})
