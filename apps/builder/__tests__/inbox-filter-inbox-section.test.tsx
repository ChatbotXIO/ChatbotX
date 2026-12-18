// @vitest-environment jsdom

import type {
  MultiSelectOption,
  MultiSelectProps,
} from "@chatbotx.io/ui/components/ui/sersavan/multi-select"
import { act, isValidElement, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { InboxUrlFilters } from "../src/features/conversations/lib/conversation-filter-url"
import { MAX_FILTER_INBOXES } from "../src/features/conversations/schema/query"

// Two Messenger pages and a WhatsApp number, as the workspace's inbox list holds them.
const WORKSPACE_INBOXES = [
  { id: "7", name: "Shop page", channel: "messenger" },
  { id: "8", name: "Outlet page", channel: "messenger" },
  { id: "9", name: "Shop number", channel: "whatsapp" },
]

const mocks = vi.hoisted(() => ({
  listState: { current: { status: "success", inboxes: [] as unknown[] } },
  invalidateInboxes: vi.fn(),
  lastProps: { current: undefined as MultiSelectProps | undefined },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/inboxes/provider/inbox-hook", () => ({
  useInboxListState: () => mocks.listState.current,
  useInvalidateInboxes: () => mocks.invalidateInboxes,
}))
vi.mock("@/features/inboxes/hooks/use-inbox-avatars", () => ({
  useInboxAvatars: () => new Map(),
}))
vi.mock("@chatbotx.io/ui/components/ui/sersavan/multi-select", () => ({
  MultiSelect: (props: MultiSelectProps) => {
    mocks.lastProps.current = props
    return null
  },
}))

const { InboxSection } = await import(
  "../src/features/conversations/components/filters/inbox-section"
)

describe("the funnel's Inbox field", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.listState.current = { status: "success", inboxes: WORKSPACE_INBOXES }
    mocks.invalidateInboxes.mockClear()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const renderInbox = (
    filters: InboxUrlFilters,
    channel?: "omnichannel" | "messenger",
  ) => {
    const onChange = vi.fn()
    act(() => {
      root.render(
        <InboxSection
          channel={channel}
          filters={filters}
          onChange={onChange}
        />,
      )
    })
    const props = mocks.lastProps.current as MultiSelectProps
    const options = props.options as MultiSelectOption[]
    return { onChange, options, props }
  }
  const summaryOf = (options: MultiSelectOption[]) =>
    options.map(({ value, label, description, disabled }) => ({
      value,
      label,
      description,
      disabled,
    }))

  test("offers every inbox with its channel under all channels and writes the picked ones", () => {
    const { onChange, options, props } = renderInbox({}, "omnichannel")
    expect(summaryOf(options)).toEqual([
      {
        value: "7",
        label: "Shop page",
        description: "fields.messenger.label",
        disabled: false,
      },
      {
        value: "8",
        label: "Outlet page",
        description: "fields.messenger.label",
        disabled: false,
      },
      {
        value: "9",
        label: "Shop number",
        description: "fields.whatsapp.label",
        disabled: false,
      },
    ])
    expect(options.every((option) => option.icon !== undefined)).toBe(true)
    expect(props.defaultValue).toEqual([])
    expect(props.placeholder).toBe("inboxFilters.rail.optionAll")
    expect(props.hideSelectAll).toBe(false)

    act(() => props.onValueChange(["9", "7"]))
    expect(onChange).toHaveBeenLastCalledWith({ inboxIds: ["9", "7"] })
    act(() => props.onValueChange([]))
    expect(onChange).toHaveBeenLastCalledWith({ inboxIds: undefined })
  })

  test("a channel narrows the inboxes, but one already chosen stays so it can be unticked", () => {
    expect(
      renderInbox({}, "messenger").options.map((option) => option.value),
    ).toEqual(["7", "8"])
    const { options, props } = renderInbox({ inboxIds: ["9"] }, "messenger")
    // Listed first, like every chosen inbox.
    expect(options.map((option) => option.value)).toEqual(["9", "7", "8"])
    expect(props.defaultValue).toEqual(["9"])
  })

  test("a chosen inbox that was removed is offered by that name, first", () => {
    const { options } = renderInbox({ inboxIds: ["7", "404"] })
    expect(options[0]).toMatchObject({
      value: "404",
      label: "inboxFilters.filterBy.inboxRemoved",
    })
  })

  test("while the inboxes load, nothing is called removed and the field says so", () => {
    mocks.listState.current = { status: "pending", inboxes: [] }
    const { options, props } = renderInbox({ inboxIds: ["7"] })
    // The chosen inbox keeps a chip until its name is known.
    expect(summaryOf(options)).toEqual([
      { value: "7", label: "…", description: undefined, disabled: false },
    ])
    expect(props.placeholder).toBe("actions.loading")
  })

  test("a failed inbox list offers a retry instead of an empty list", () => {
    mocks.listState.current = { status: "error", inboxes: [] }
    const { props } = renderInbox({})
    const indicator = props.emptyIndicator as ReactElement<{
      onClick: () => void
    }>
    expect(isValidElement(indicator)).toBe(true)
    act(() => indicator.props.onClick())
    expect(mocks.invalidateInboxes).toHaveBeenCalledTimes(1)
  })

  test("at the limit every unticked inbox is disabled and the hint names the limit", () => {
    // The other choices are inboxes removed since: only the three listed could be added.
    const full = Array.from(
      { length: MAX_FILTER_INBOXES },
      (_, i) => `${i + 100}`,
    )
    const { options, props } = renderInbox({ inboxIds: full })
    const listed = options.filter((option) => !full.includes(option.value))
    expect(listed.every((option) => option.disabled)).toBe(true)
    expect(props.hideSelectAll).toBe(true)
    expect(container.textContent).toContain(
      `inboxFilters.filterBy.limit:{"max":${MAX_FILTER_INBOXES}}`,
    )
  })

  test("one short of the limit every inbox can be ticked, but not all at once", () => {
    const almost = Array.from(
      { length: MAX_FILTER_INBOXES - 1 },
      (_, i) => `${i + 100}`,
    )
    const { options, props } = renderInbox({ inboxIds: almost })
    expect(options.some((option) => option.disabled)).toBe(false)
    expect(props.hideSelectAll).toBe(true)
    expect(container.textContent).not.toContain("inboxFilters.filterBy.limit")
  })
})
