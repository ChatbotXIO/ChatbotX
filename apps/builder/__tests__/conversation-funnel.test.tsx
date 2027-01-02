import { Form } from "@chatbotx.io/ui/components/ui/form"
import { TooltipProvider } from "@chatbotx.io/ui/components/ui/tooltip"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { useForm } from "react-hook-form"
import { afterEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import type {
  AdvancedConversationFilters,
  InboxUrlFilters,
} from "../src/features/conversations/lib/conversation-filter-url"

// Only the data hooks and the contact-filter dialog are replaced; the funnel, its
// form fields, tooltip and popover are the real components.
// The AI Insights group needs a QueryClient; it is covered by its own tests.
vi.mock(
  "../src/features/conversation-intelligence/components/intelligence-filter",
  () => ({
    IntelligenceFilter: () => null,
  }),
)
vi.mock("../src/features/contact-filter", () => ({
  ContactFilterDialog: () => <button type="button">More Options</button>,
}))
vi.mock("../src/features/inboxes/provider/inbox-hook", () => ({
  useConfiguredInboxTypeOptions: () => [
    { label: "All channels", value: "omnichannel" },
    { label: "Messenger", value: "messenger" },
  ],
  useInboxListState: () => ({
    status: "success",
    inboxes: [{ id: "7", name: "Shop page", channel: "messenger" }],
  }),
  useInvalidateInboxes: () => vi.fn(),
}))
vi.mock("../src/features/inboxes/hooks/use-inbox-avatars", () => ({
  useInboxAvatars: () => new Map(),
}))
vi.mock("../src/features/response-sla/provider/response-sla-hook", () => ({
  useResponseSlaEnabled: () => false,
}))
vi.mock(
  "../src/features/workspaces/provider/workspace-display-settings-provider",
  () => ({ useTimeDisplayFormat: () => ({ datePickerProps: {} }) }),
)
vi.mock("@/features/users/provider/user-hook", () => ({
  useContactAssigneeMultiSelectOptions: () => ({
    isPending: false,
    groups: [{ heading: "Agents", options: [{ label: "Ann", value: "u_1" }] }],
  }),
}))

// jsdom has no PointerEvent constructor; Base UI's checkbox dispatches one when clicked.
if (typeof globalThis.PointerEvent === "undefined") {
  class PointerEventPolyfill extends MouseEvent {
    constructor(type: string, params: MouseEventInit = {}) {
      super(type, params)
    }
  }
  Object.assign(globalThis, { PointerEvent: PointerEventPolyfill })
}

const { ConversationFilter } = await import(
  "../src/features/conversations/conversation-filter"
)

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
})

function Harness({
  conditionCount,
  defaults,
  filters,
  hasStore,
  onChange,
}: {
  conditionCount: number
  defaults: AdvancedConversationFilters
  filters: InboxUrlFilters
  hasStore: boolean
  onChange: (next: InboxUrlFilters) => void
}) {
  const instance = useForm<AdvancedConversationFilters>({
    defaultValues: {
      channel: "omnichannel",
      tags: [],
      contactFilter: { operator: "and", conditions: [] },
      ...defaults,
    },
  })
  return (
    <Form {...instance}>
      <form>
        <ConversationFilter
          conditionCount={conditionCount}
          filters={filters}
          hasStore={hasStore}
          onChange={onChange}
        />
      </form>
    </Form>
  )
}

const renderFunnel = ({
  conditionCount = 0,
  defaults = {},
  filters = {},
  hasStore = true,
}: {
  conditionCount?: number
  defaults?: AdvancedConversationFilters
  filters?: InboxUrlFilters
  hasStore?: boolean
} = {}) => {
  const onChange = vi.fn()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() =>
    root?.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <TooltipProvider>
          <Harness
            conditionCount={conditionCount}
            defaults={defaults}
            filters={filters}
            hasStore={hasStore}
            onChange={onChange}
          />
        </TooltipProvider>
      </NextIntlClientProvider>,
    ),
  )
  return { onChange }
}

const trigger = () => container?.querySelector("button") as HTMLButtonElement
const open = () => act(() => trigger().click())
const panel = () => document.querySelector('[data-slot="popover-content"]')

describe("the funnel", () => {
  test("is a named icon button, with no count while nothing is set", () => {
    renderFunnel()
    expect(trigger().getAttribute("aria-label")).toBe("Filters")
    expect(trigger().textContent).toBe("")
  })

  test("shows the count the list hands it, as its name and its badge", () => {
    renderFunnel({ conditionCount: 8 })
    expect(trigger().getAttribute("aria-label")).toBe("Filters (8)")
    expect(trigger().textContent).toBe("8")
  })

  test("lists Channel, Inbox, Status, Assignee, Orders and the contact filter in that order, with no Handled by (that select lives in the header)", () => {
    renderFunnel()
    open()
    const text = panel()?.textContent ?? ""
    const positions = [
      "Channel",
      "Inbox",
      "Status",
      "Assignee",
      "Orders",
      "More Options",
    ].map((label) => text.indexOf(label))
    expect(positions).not.toContain(-1)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
    expect(text).not.toContain("Handled by")
    // The old "Tags" label no longer names the status field.
    expect(text).not.toContain("Tags")
  })

  test("the Orders section exists only for a workspace with a store", () => {
    renderFunnel({ hasStore: false })
    open()
    expect(panel()?.textContent).toContain("Assignee")
    expect(panel()?.textContent).not.toContain("Orders")
  })

  test("Assignee and Orders are labelled fields like Channel and Status, naming the choice", () => {
    renderFunnel({ filters: { assignedIds: ["u_1"] } })
    open()
    const pickers = Array.from(
      document.querySelectorAll('[data-slot="popover-trigger"]'),
    ).filter((el) => el.hasAttribute("aria-labelledby"))
    expect(
      pickers.map(
        (el) =>
          document.getElementById(
            el.getAttribute("aria-labelledby")?.split(" ")[0] ?? "",
          )?.textContent,
      ),
    ).toEqual(["Assignee", "Orders"])
    expect(
      pickers.map((el) => el.querySelector(".truncate")?.textContent),
    ).toEqual(["Ann", "Any"])
  })

  test("Assignee writes the URL filters at once", () => {
    const { onChange } = renderFunnel({ filters: { assignedIds: ["u_1"] } })
    open()
    const assignee = Array.from(
      document.querySelectorAll<HTMLElement>('[data-slot="popover-trigger"]'),
    ).find((el) => el.querySelector(".truncate")?.textContent === "Ann")
    act(() => assignee?.click())
    const box = document.querySelector('[role="checkbox"][aria-checked="true"]')
    act(() => (box as HTMLElement).click())
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ assignedIds: undefined }),
    )
  })
})
