// @vitest-environment jsdom

import type { ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  selectHandlers: [] as ((value: string) => void)[],
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@chatbotx.io/ui/components/ui/select", () => ({
  Select: ({
    children,
    onValueChange,
  }: {
    children: ReactNode
    onValueChange: (value: string) => void
  }) => {
    mocks.selectHandlers.push(onValueChange)
    return <div>{children}</div>
  },
  SelectContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SelectItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectTrigger: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SelectValue: () => null,
}))
vi.mock("@/features/meta-conversions/components/currency-select", () => ({
  CurrencySelect: () => <div data-testid="currency-select" />,
}))

const { RuleValueFields } = await import(
  "@/features/conversions/components/rule-value-fields"
)
const { newDraft, normalizeDraft } = await import(
  "@/features/conversions/lib/rule-form"
)

describe("rule value fields", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.selectHandlers = []
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("hides currency for order total and clears it when switching away from fixed", () => {
    const onChange = vi.fn()
    const fixed = normalizeDraft({
      ...newDraft("USD"),
      trigger: { type: "contactReplied", firstReplyOnly: false },
      eventType: "purchase",
      valueSource: "fixed",
      value: "10",
      currency: "USD",
    })

    act(() =>
      root.render(<RuleValueFields draft={fixed} onChange={onChange} />),
    )
    expect(
      container.querySelector("[data-testid=currency-select]"),
    ).not.toBeNull()

    act(() => mocks.selectHandlers[0]?.("lead"))
    const changed = onChange.mock.calls.at(-1)?.[0]
    expect(changed).toMatchObject({ valueSource: "none", currency: "" })

    act(() =>
      root.render(
        <RuleValueFields draft={newDraft("USD")} onChange={onChange} />,
      ),
    )
    expect(container.querySelector("[data-testid=currency-select]")).toBeNull()
  })
})
