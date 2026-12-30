// @vitest-environment jsdom

import type { AnyAdsConversionRuleTrigger } from "@chatbotx.io/business/ads-conversion/schema"
import type { ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  select: null as null | {
    value: string[]
    onValueChange: (value: string[]) => void
  },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ list: (items: string[]) => items.join(", ") }),
}))
vi.mock("@chatbotx.io/ui/components/ui/select", () => ({
  Select: (props: {
    multiple?: boolean
    value: string[]
    onValueChange: (value: string[]) => void
    children: ReactNode
  }) => {
    if (props.multiple) {
      mocks.select = props
    }
    return <div>{props.children}</div>
  },
  SelectContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SelectItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectTrigger: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SelectValue: ({ children }: { children?: () => ReactNode }) => (
    <output>{children?.()}</output>
  ),
}))
vi.mock("@/features/conversions/components/rule-options-picker", () => ({
  RuleOptionsPicker: () => null,
}))

const { RuleTriggerFields } = await import(
  "@/features/conversions/components/rule-trigger-fields"
)

let container: HTMLDivElement
let root: Root
const onChange = vi.fn()

const render = (trigger: AnyAdsConversionRuleTrigger) =>
  act(() =>
    root.render(
      <RuleTriggerFields
        allowTemplates
        destination={null}
        onChange={onChange}
        trigger={trigger}
      />,
    ),
  )

// The trigger kind's select renders its value first, the order source last.
const summary = () =>
  Array.from(container.querySelectorAll("output")).at(-1)?.textContent

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  // The checkbox re-dispatches its click as a pointer event, which jsdom lacks.
  vi.stubGlobal("PointerEvent", MouseEvent)
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  onChange.mockReset()
  mocks.select = null
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe("the order source field of an order rule", () => {
  test("reads as all sources until some are picked", () => {
    render({ type: "orderStatus", statuses: ["orderPaid"] })
    expect(summary()).toBe("conversions.rule.form.allOrderSources")

    render({
      type: "orderStatus",
      statuses: ["orderPaid"],
      sources: ["manual"],
    })
    expect(summary()).toBe("fields.inbox.label")
  })

  test("stores the picked sources in one order, and drops the list when none is left", () => {
    render({ type: "orderStatus", statuses: ["orderPaid"] })

    act(() => mocks.select?.onValueChange(["manual", "webshop"]))
    expect(onChange).toHaveBeenLastCalledWith({
      type: "orderStatus",
      statuses: ["orderPaid"],
      sources: ["webshop", "manual"],
    })

    act(() => mocks.select?.onValueChange([]))
    expect(onChange.mock.lastCall?.[0].sources).toBeUndefined()
  })

  test("ticking another order state keeps the sources", () => {
    render({
      type: "orderStatus",
      statuses: ["orderPaid"],
      sources: ["manual"],
    })

    act(() =>
      container.querySelector<HTMLElement>('[role="checkbox"]')?.click(),
    )

    expect(onChange).toHaveBeenLastCalledWith({
      type: "orderStatus",
      statuses: ["orderPaid", "newOrder"],
      sources: ["manual"],
    })
  })

  test("is not shown for another trigger", () => {
    render({ type: "contactReplied", firstReplyOnly: true })
    expect(mocks.select).toBeNull()
  })
})
