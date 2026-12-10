import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { AiStepHeader } from "../src/features/social-posts-ai/components/ai-step-header"
import { AiSuggestionCard } from "../src/features/social-posts-ai/components/ai-suggestion-card"
import { ChoiceCard } from "../src/features/social-posts-ai/components/choice-card"
import { SelfServeButton } from "../src/features/social-posts-ai/components/self-serve-button"

let container: HTMLDivElement
let root: Root

const render = (ui: React.ReactNode) => {
  act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        {ui}
      </NextIntlClientProvider>,
    )
  })
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("AiSuggestionCard", () => {
  test("renders a tinted, 44px-tall button and calls onSelect", () => {
    const onSelect = vi.fn()
    render(
      <AiSuggestionCard
        onSelect={onSelect}
        sourceLabel="From products"
        title="Salt coffee"
      />,
    )
    const button = container.querySelector("button")
    expect(button?.className).toContain("bg-primary/10")
    expect(button?.className).toContain("rounded-xl")
    expect(button?.className).toContain("min-h-11")
    expect(button?.textContent).toContain("From products")
    expect(button?.hasAttribute("aria-pressed")).toBe(false)
    act(() => button?.click())
    expect(onSelect).toHaveBeenCalledTimes(1)
  })

  test("shows the note in the amber role colors only when given", () => {
    render(
      <AiSuggestionCard
        note="You give the offer, AI writes"
        onSelect={vi.fn()}
        sourceLabel="Soon"
        title="Year-end offer"
      />,
    )
    const note = container.querySelector(".bg-amber-500\\/10")
    expect(note?.className).toContain("text-amber-700")
    expect(note?.textContent).toBe("You give the offer, AI writes")

    render(<AiSuggestionCard onSelect={vi.fn()} sourceLabel="Soon" title="x" />)
    expect(container.querySelector(".bg-amber-500\\/10")).toBeNull()
  })
})

describe("SelfServeButton", () => {
  test("has a dashed border", () => {
    render(<SelfServeButton>My idea</SelfServeButton>)
    expect(container.querySelector("button")?.className).toContain(
      "border-dashed",
    )
  })
})

describe("ChoiceCard", () => {
  test("is a tinted card; selected is pressed with the primary border", () => {
    render(
      <ChoiceCard
        description="Peak hour"
        onSelect={vi.fn()}
        selected
        title="Now"
      />,
    )
    const button = container.querySelector("button")
    expect(button?.getAttribute("aria-pressed")).toBe("true")
    expect(button?.classList.contains("border-primary")).toBe(true)
    expect(button?.classList.contains("bg-primary/10")).toBe(true)
    expect(button?.textContent).toContain("Peak hour")
  })

  test("an unselected card is not pressed", () => {
    render(<ChoiceCard onSelect={vi.fn()} selected={false} title="Later" />)
    const button = container.querySelector("button")
    expect(button?.getAttribute("aria-pressed")).toBe("false")
    expect(button?.classList.contains("border-primary")).toBe(false)
    expect(button?.classList.contains("border-transparent")).toBe(true)
  })
})

describe("AiStepHeader", () => {
  test("shows the step, fills exactly that many segments and wires the buttons", () => {
    const onBack = vi.fn()
    const onSaveDraft = vi.fn()
    render(<AiStepHeader onBack={onBack} onSaveDraft={onSaveDraft} step={2} />)
    expect(container.textContent).toContain("Step 2 / 5")
    const segments = container.querySelectorAll("[data-slot='step-segment']")
    expect(segments).toHaveLength(5)
    expect(
      Array.from(segments).filter((s) =>
        s.className.split(" ").includes("bg-primary"),
      ),
    ).toHaveLength(2)

    const buttons = container.querySelectorAll("button")
    act(() => buttons[0]?.click())
    act(() => buttons[1]?.click())
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(onSaveDraft).toHaveBeenCalledTimes(1)
    expect(buttons[1]?.textContent).toBe("Save as draft")
  })

  test("the review step is step 5 of 5 with every segment filled and its own trailing action", () => {
    render(
      <AiStepHeader
        onBack={vi.fn()}
        step={5}
        trailing={<button type="button">Edit more</button>}
      />,
    )
    expect(container.textContent).toContain("Step 5 / 5")
    const filled = Array.from(
      container.querySelectorAll("[data-slot='step-segment']"),
    ).filter((s) => s.className.split(" ").includes("bg-primary"))
    expect(filled).toHaveLength(5)
    expect(container.textContent).toContain("Edit more")
    expect(container.textContent).not.toContain("Save as draft")
  })

  test("step 1 has no Back button: nothing comes before it", () => {
    render(<AiStepHeader onBack={vi.fn()} step={1} />)
    expect(container.querySelector('[aria-label="Back"]')).toBeNull()
    expect(container.querySelectorAll("button")).toHaveLength(0)
  })
})
