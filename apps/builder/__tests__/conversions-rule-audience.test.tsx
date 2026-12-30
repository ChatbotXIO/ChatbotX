// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
const { RuleAudienceField } = await import(
  "@/features/conversions/components/rule-audience-field"
)

describe("who the rule sends for", () => {
  let container: HTMLDivElement
  let root: Root
  const onChange = vi.fn()

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (adCustomersOnly: boolean, locked = false) =>
    act(() =>
      root.render(
        <RuleAudienceField
          adCustomersOnly={adCustomersOnly}
          locked={locked}
          onAdCustomersOnlyChange={onChange}
        />,
      ),
    )
  const label = () => container.querySelector("label") as HTMLLabelElement
  const toggle = () => container.querySelector("[role=switch]") as HTMLElement
  const description = () =>
    document.getElementById(toggle().getAttribute("aria-describedby") ?? "")
      ?.textContent

  test("is its own section, headed and naming the switch", () => {
    render(true)

    const section = container.querySelector("section") as HTMLElement
    expect(
      document.getElementById(section.getAttribute("aria-labelledby") ?? "")
        ?.textContent,
    ).toBe("conversions.rule.form.audienceHeading")
    expect(label().textContent).toBe("conversions.rule.form.adCustomersOnly")
    expect(description()).toBe(
      "conversions.rule.form.adCustomersOnlyDescription",
    )
  })

  test("turning it off reports every customer", () => {
    render(true)
    expect(toggle().getAttribute("aria-checked")).toBe("true")

    act(() => label().click())

    expect(onChange).toHaveBeenCalledWith(false, expect.anything())
  })

  test("a destination for ad customers only keeps it on, disabled, and says why", () => {
    render(false, true)

    expect(toggle().getAttribute("aria-checked")).toBe("true")
    expect(toggle().hasAttribute("data-disabled")).toBe(true)
    expect(description()).toBe(
      "conversions.rule.apply.rejected.audienceNotSupported",
    )
  })
})
