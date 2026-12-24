// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsEntityAdvice } from "@/features/ads/components/ads-entity-advice"
import { adviceTypeLabel } from "@/features/ads/lib/advice-type-label"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}))

const item = (patch: { type: string | null; url?: string | null }) => ({
  body: null,
  liftEstimate: null,
  url: null,
  objectIds: ["21"],
  ...patch,
})

describe("adviceTypeLabel", () => {
  test.each([
    ["bid_and_budget:SUGGEST_BUDGET", "Bid and budget: Suggest budget"],
    ["CAMPAIGN_BUDGET", "Campaign budget"],
    ["KEYWORD", "Keyword"],
    ["", null],
    [null, null],
  ])("%s", (type, label) => {
    expect(adviceTypeLabel(type)).toBe(label)
  })
})

describe("AdsEntityAdvice", () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ""
  })

  test("each item shows its type, and a link only when the network gave one", async () => {
    await act(async () =>
      root.render(
        <AdsEntityAdvice
          advice={[
            item({ type: "bid_and_budget:SUGGEST_BUDGET" }),
            item({ type: "KEYWORD", url: "https://ads.google.com/x" }),
          ]}
          name="Spring"
        />,
      ),
    )
    await act(async () =>
      container.querySelector<HTMLElement>("button")?.click(),
    )
    const text = document.body.textContent ?? ""
    expect(text).toContain("Bid and budget: Suggest budget")
    expect(text).toContain("Keyword")
    expect(document.body.querySelectorAll("a[href]")).toHaveLength(1)
    // A typed item needs no "no description" line.
    expect(text).not.toContain("ads.entity.advice.noText")
  })
})
