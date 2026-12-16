// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { GuidedStepRail } from "../src/features/social-posts-ai/components/guided/step-rail"
import type { GuidedStep } from "../src/features/social-posts-ai/lib/guided-flow-state"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const LEADING_NUMBER = /^\d/

let container: HTMLDivElement
let root: Root

const render = async (
  current: GuidedStep,
  onSelect: (step: GuidedStep) => void,
  { furthest = current, locked = false } = {},
) => {
  await act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <GuidedStepRail
          current={current}
          furthest={furthest}
          locked={locked}
          onSelect={onSelect}
        />
      </NextIntlClientProvider>,
    )
  })
}
const steps = () =>
  Array.from(container.querySelectorAll("button")) as HTMLButtonElement[]

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
})

describe("GuidedStepRail", () => {
  test("lists the five steps by name and marks the current one", async () => {
    await render(3, vi.fn())

    expect(
      steps().map((step) => step.textContent?.replace(LEADING_NUMBER, "")),
    ).toEqual(["Topic", "Content", "Image / video", "Posting time", "Review"])
    const current = steps().filter(
      (step) => step.getAttribute("aria-current") === "step",
    )
    expect(current.map((step) => step.textContent)).toEqual(["3Image / video"])
  })

  test("a step already done opens again; the current and later ones cannot be pressed", async () => {
    const onSelect = vi.fn()
    await render(3, onSelect)

    expect(steps().map((step) => step.disabled)).toEqual([
      false,
      false,
      true,
      true,
      true,
    ])
    await act(() => steps()[0]?.click())
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(1)
  })

  test("back on step 1, the steps reached before open again", async () => {
    const onSelect = vi.fn()
    await render(1, onSelect, { furthest: 5 })

    expect(steps().map((step) => step.disabled)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ])
    await act(() => steps()[1]?.click())
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(2)
  })

  test("while the AI works every step is locked", async () => {
    await render(4, vi.fn(), { furthest: 5, locked: true })

    expect(steps().every((step) => step.disabled)).toBe(true)
  })
})
