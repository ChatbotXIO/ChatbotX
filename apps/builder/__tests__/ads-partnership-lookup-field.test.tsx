// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const { PartnershipLookupField } = await import(
  "@/features/ads-campaign/components/partnership-lookup-field"
)

let container: HTMLDivElement
let root: Root
const onFind = vi.fn()
const onClear = vi.fn()
const onSubmit = vi.fn((event: { preventDefault(): void }) =>
  event.preventDefault(),
)

const render = (lookup: { adCodes: string[] } | null = null) =>
  act(() => {
    root.render(
      <form onSubmit={onSubmit}>
        <PartnershipLookupField
          inputId="lookup"
          lookup={lookup}
          onClear={onClear}
          onFind={onFind}
        />
      </form>,
    )
  })

const type = (text: string) => {
  const input = container.querySelector("input") as HTMLInputElement
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set
  act(() => {
    setValue?.call(input, text)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  return input
}

beforeEach(() => {
  vi.clearAllMocks()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("PartnershipLookupField", () => {
  test("finds a pasted post link with the Find button", () => {
    render()
    type("https://www.instagram.com/p/AbC/?igsh=1")
    act(() => container.querySelector("button")?.click())

    expect(onFind).toHaveBeenCalledWith({
      permalinks: ["https://www.instagram.com/p/AbC/"],
    })
  })

  test("Enter finds the post and does not submit the ad form around it", () => {
    render()
    const input = type("CODE1")
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      )
    })

    expect(onFind).toHaveBeenCalledWith({ adCodes: ["CODE1"] })
    expect(onSubmit).not.toHaveBeenCalled()
  })

  test("says what to paste when it is neither a link nor a code", () => {
    render()
    type("two words")
    act(() => container.querySelector("button")?.click())

    expect(onFind).not.toHaveBeenCalled()
    expect(container.textContent).toContain(
      "adsCampaign.partnership.lookup.invalid",
    )
  })

  test("offers only Clear while a lookup is in effect", () => {
    render({ adCodes: ["CODE1"] })
    const buttons = container.querySelectorAll("button")

    expect(buttons).toHaveLength(1)
    expect(container.textContent).toContain("actions.clear")
    act(() => buttons[0]?.click())
    expect(onClear).toHaveBeenCalled()
  })
})
