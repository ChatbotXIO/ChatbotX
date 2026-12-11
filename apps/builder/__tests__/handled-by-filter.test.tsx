import { TooltipProvider } from "@chatbotx.io/ui/components/ui/tooltip"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { HandledByFilter } from "../src/features/conversations/components/filters/handled-by-filter"
import type { InboxUrlFilters } from "../src/features/conversations/lib/conversation-filter-url"

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
})

const render = (filters: InboxUrlFilters = {}) => {
  const onChange = vi.fn()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() =>
    root?.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <TooltipProvider>
          <HandledByFilter filters={filters} onChange={onChange} />
        </TooltipProvider>
      </NextIntlClientProvider>,
    ),
  )
  return onChange
}

const trigger = () =>
  document.querySelector<HTMLButtonElement>('[aria-label^="Handled by"]')

const openMenu = () => {
  const button = trigger()
  if (!button) {
    throw new Error("no Handled by button")
  }
  act(() => button.focus())
  act(() => {
    button.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" }),
    )
  })
  return Array.from(
    document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
  )
}

describe("the header's Handled by menu", () => {
  test("names the selected option and has All selected by default", () => {
    render()
    expect(trigger()?.getAttribute("aria-label")).toBe("Handled by: All")
    const options = openMenu()
    expect(options.map((option) => option.textContent)).toEqual([
      "All",
      "Bot",
      "Human",
    ])
    expect(
      options.map((option) => option.getAttribute("aria-checked")),
    ).toEqual(["true", "false", "false"])
  })

  test("a selected option names the button and is the one checked", () => {
    render({ botCategory: "human" })
    expect(trigger()?.getAttribute("aria-label")).toBe("Handled by: Human")
    expect(
      openMenu().map((option) => option.getAttribute("aria-checked")),
    ).toEqual(["false", "false", "true"])
  })

  test.each([
    [1, "bot"],
    [2, "human"],
  ] as const)("option %i sets botCategory, clears the AI state and keeps the kind", (index, botCategory) => {
    const onChange = render({ kind: "direct", aiState: "handling" })
    const options = openMenu()
    act(() => options[index]?.click())
    expect(onChange).toHaveBeenCalledWith({
      kind: "direct",
      aiState: undefined,
      botCategory,
    })
  })

  test("All clears botCategory", () => {
    const onChange = render({ botCategory: "bot" })
    const options = openMenu()
    act(() => options[0]?.click())
    expect(onChange).toHaveBeenCalledWith({
      aiState: undefined,
      botCategory: undefined,
    })
  })
})
