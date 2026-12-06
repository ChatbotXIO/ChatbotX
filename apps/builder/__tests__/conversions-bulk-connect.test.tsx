// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

const mocks = vi.hoisted(() => ({
  bulkAction: vi.fn(),
  batchCreate: vi.fn(),
  replace: vi.fn(),
  invalidate: vi.fn(),
  searchParams: { value: new URLSearchParams() },
  suggestions: {
    value: { isPending: false, isError: false, data: undefined as unknown },
  },
  lastSuggestionKey: { value: undefined as unknown },
  destinations: {
    value: { isPending: false, isError: false, data: undefined as unknown },
  },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({ number: String }),
}))
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("next/navigation", () => {
  const router = { replace: mocks.replace }
  return {
    useSearchParams: () => mocks.searchParams.value,
    useRouter: () => router,
  }
})
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (action: (input: unknown) => unknown) => ({
    isPending: false,
    execute: (input: unknown) => action(input),
    executeAsync: async (input: unknown) => await action(input),
  }),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/actions/destination", () => ({
  startBulkCapiConnectAction: mocks.bulkAction,
}))
vi.mock("@/features/conversions/actions/rule", () => ({
  batchCreateConversionRulesAction: mocks.batchCreate,
}))
vi.mock("@/features/conversions/lib/rule-sentence", () => ({
  describeRule: (_t: unknown, _f: unknown, rule: { eventType: string }) =>
    `rule:${rule.eventType}`,
  ruleOf: (rule: { eventType: string }) => ({ eventType: rule.eventType }),
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useConversionDestinations: () => mocks.destinations.value,
  useInvalidateConversions: () => mocks.invalidate,
  useBulkRuleSuggestions: (keys: unknown) => {
    mocks.lastSuggestionKey.value = keys
    const data = mocks.suggestions.value.data as
      | { data: { origin: string }[] }
      | undefined
    return { rules: (data?.data ?? []).filter((r) => r.origin === "workspace") }
  },
}))

const { WorthConnecting } = await import(
  "@/features/conversions/components/overview-sections"
)
const { BulkConnectResult } = await import(
  "@/features/conversions/components/bulk-connect-result"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)
const { toggleBulkSelection, bulkChannelOf } = await import(
  "@/features/conversions/lib/bulk-connect"
)
const { BULK_CONNECT_MAX_INTEGRATIONS } = await import(
  "@/features/meta-conversions/lib/capi-connect-result"
)

const item = (
  channel: "messenger" | "instagram" | "whatsapp",
  id: string,
  classification: "notConnected" | "ready" | "unavailable" = "notConnected",
) => ({
  destinationKey: `meta:${channel}:${id}`,
  platform: "meta",
  channel,
  integrationId: id,
  name: `${channel} ${id}`,
  adCustomers30d: 4,
  setup: { classification, stage: "connect" as const, steps: [] },
})

const access = (isSuperAdmin: boolean) =>
  makeConversionsAccess({ isSuperAdmin })

describe("bulk selection rules", () => {
  test("only unconnected Messenger and Instagram destinations qualify", () => {
    expect(bulkChannelOf(item("messenger", "1"))).toBe("messenger")
    expect(bulkChannelOf(item("instagram", "2"))).toBe("instagram")
    expect(bulkChannelOf(item("whatsapp", "3"))).toBeNull()
    expect(bulkChannelOf(item("messenger", "4", "ready"))).toBeNull()
    expect(bulkChannelOf(item("instagram", "5", "unavailable"))).toBeNull()
  })

  test("ticking a destination of another channel starts a separate group", () => {
    const first = toggleBulkSelection(null, item("messenger", "1"))
    const second = toggleBulkSelection(first.selection, item("messenger", "2"))
    const other = toggleBulkSelection(second.selection, item("instagram", "9"))

    expect(second.selection?.items).toHaveLength(2)
    expect(second.startedNewGroup).toBe(false)
    expect(other.selection).toEqual({
      channel: "instagram",
      items: [{ destinationKey: "meta:instagram:9", integrationId: "9" }],
    })
    expect(other.startedNewGroup).toBe(true)
  })

  test("unticking the last destination clears the selection, and WhatsApp is ignored", () => {
    const one = toggleBulkSelection(null, item("messenger", "1"))

    expect(
      toggleBulkSelection(one.selection, item("messenger", "1")).selection,
    ).toBeNull()
    expect(
      toggleBulkSelection(one.selection, item("whatsapp", "7")).selection,
    ).toBe(one.selection)
  })

  test("a group never grows past what one confirmation may connect", () => {
    let selection = null as ReturnType<typeof toggleBulkSelection>["selection"]
    for (let id = 1; id <= BULK_CONNECT_MAX_INTEGRATIONS + 3; id += 1) {
      selection = toggleBulkSelection(
        selection,
        item("messenger", String(id)),
      ).selection
    }

    expect(selection?.items).toHaveLength(BULK_CONNECT_MAX_INTEGRATIONS)
  })
})

describe("bulk connect UI", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    // jsdom has no PointerEvent, which the checkbox primitive constructs on click.
    Object.assign(window, { PointerEvent: MouseEvent })
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    sessionStorage.clear()
    mocks.searchParams.value = new URLSearchParams()
    mocks.suggestions.value = {
      isPending: false,
      isError: false,
      data: undefined,
    }
    mocks.destinations.value = {
      isPending: false,
      isError: false,
      data: {
        pages: [
          {
            data: [
              item("messenger", "1"),
              item("messenger", "2"),
              item("instagram", "3"),
              item("whatsapp", "4"),
            ],
            nextCursor: null,
          },
        ],
      },
    }
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (node: ReactNode, isSuperAdmin = true) => {
    act(() => {
      root.render(
        <ConversionsAccessProvider access={access(isSuperAdmin)}>
          {node}
        </ConversionsAccessProvider>,
      )
    })
  }
  const checkboxes = () =>
    Array.from(container.querySelectorAll<HTMLElement>('[role="checkbox"]'))
  const click = (element: Element | null | undefined) => {
    act(() => {
      element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
  }
  const bar = () => container.querySelector("section[aria-label]:last-of-type")

  test("WhatsApp rows get no checkbox and no action shows before anything is ticked", () => {
    render(<WorthConnecting workspaceId="ws-1" />)

    expect(checkboxes()).toHaveLength(3)
    expect(container.textContent).not.toContain("conversions.bulk.connect")
  })

  test("ticking two Pages shows the sticky action with the count, and a click sends the channel with every id", () => {
    render(<WorthConnecting workspaceId="ws-1" />)

    click(checkboxes()[0])
    click(checkboxes()[1])

    expect(container.textContent).toContain(
      'conversions.bulk.connectMessenger:{"count":2}',
    )
    const action = Array.from(container.querySelectorAll("button")).find(
      (button) =>
        button.textContent?.includes("conversions.bulk.connectMessenger"),
    )
    click(action)

    expect(mocks.bulkAction).toHaveBeenCalledWith("ws-1", {
      selections: [
        { channel: "messenger", integrationId: "1" },
        { channel: "messenger", integrationId: "2" },
      ],
    })
    expect(
      JSON.parse(
        sessionStorage.getItem("conversions-bulk-targets:ws-1") ?? "[]",
      ),
    ).toEqual(["meta:messenger:1", "meta:messenger:2"])
  })

  test("ticking an Instagram account starts its own group and explains the split", () => {
    render(<WorthConnecting workspaceId="ws-1" />)
    click(checkboxes()[0])
    expect(container.textContent).not.toContain("conversions.bulk.split")

    click(checkboxes()[2])

    expect(container.textContent).toContain(
      'conversions.bulk.connectInstagram:{"count":1}',
    )
    expect(container.textContent).not.toContain(
      "conversions.bulk.connectMessenger",
    )
    expect(container.textContent).toContain("conversions.bulk.split")
    expect(bar()).not.toBeNull()
  })

  test("a member who is not a super admin sees disabled checkboxes", () => {
    render(<WorthConnecting workspaceId="ws-1" />, false)

    expect(
      checkboxes().every(
        (box) =>
          box.getAttribute("aria-disabled") === "true" ||
          box.hasAttribute("disabled") ||
          box.hasAttribute("data-disabled"),
      ),
    ).toBe(true)
    click(checkboxes()[0])
    expect(container.textContent).not.toContain("conversions.bulk.connect")
  })

  test("the result shows the counts from the redirect and cleans the URL", () => {
    mocks.searchParams.value = new URLSearchParams(
      "capiConnect=batch&connected=7&failed=2&q=shop",
    )
    const onShowFailed = vi.fn()

    render(<BulkConnectResult onShowFailed={onShowFailed} />)

    expect(container.textContent).toContain(
      'conversions.bulk.result.summary:{"connected":7,"failed":2}',
    )
    expect(mocks.replace).toHaveBeenCalledWith(
      expect.stringContaining("?q=shop"),
      { scroll: false },
    )
    expect(mocks.invalidate).toHaveBeenCalled()
    const show = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "conversions.bulk.result.showFailed",
    )
    click(show)
    expect(onShowFailed).toHaveBeenCalledTimes(1)
  })

  test("an all-connected result has no failure text", () => {
    mocks.searchParams.value = new URLSearchParams(
      "capiConnect=batch&connected=3&failed=0",
    )

    render(<BulkConnectResult onShowFailed={vi.fn()} />)

    expect(container.textContent).toContain(
      'conversions.bulk.result.allConnected:{"count":3}',
    )
    expect(container.textContent).not.toContain("showFailed")
  })

  test("a page not reached from a bulk connect shows nothing", () => {
    mocks.searchParams.value = new URLSearchParams("capiConnect=success")

    render(<BulkConnectResult onShowFailed={vi.fn()} />)

    expect(container.textContent).toBe("")
  })

  test("the rules other destinations use are previewed on click and created only on the explicit apply", async () => {
    sessionStorage.setItem(
      "conversions-bulk-targets:ws-1",
      JSON.stringify(["meta:messenger:1", "meta:messenger:2"]),
    )
    mocks.searchParams.value = new URLSearchParams(
      "capiConnect=batch&connected=2&failed=0",
    )
    mocks.suggestions.value = {
      isPending: false,
      isError: false,
      data: {
        data: [
          {
            eventType: "lead",
            trigger: {},
            valueSource: "none",
            value: null,
            origin: "workspace",
          },
          {
            eventType: "purchase",
            trigger: {},
            valueSource: "none",
            value: null,
            origin: "starter",
          },
        ],
      },
    }
    mocks.batchCreate.mockResolvedValue({
      data: { results: [{ status: "created" }, { status: "alreadyExists" }] },
    })

    render(<BulkConnectResult onShowFailed={vi.fn()} />)

    expect(mocks.lastSuggestionKey.value).toEqual([
      "meta:messenger:1",
      "meta:messenger:2",
    ])
    expect(container.textContent).toContain('"rules":1,"destinations":2')
    expect(container.textContent).not.toContain("rule:lead")
    expect(mocks.batchCreate).not.toHaveBeenCalled()

    click(
      Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === "conversions.bulk.result.preview",
      ),
    )
    expect(container.textContent).toContain("rule:lead")
    expect(container.textContent).not.toContain("rule:purchase")
    expect(mocks.batchCreate).not.toHaveBeenCalled()

    await act(() => {
      Array.from(container.querySelectorAll("button"))
        .find((button) =>
          button.textContent?.includes("conversions.bulk.result.apply:"),
        )
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(mocks.batchCreate).toHaveBeenCalledTimes(1)
    expect(mocks.batchCreate).toHaveBeenCalledWith("ws-1", {
      rule: { eventType: "lead" },
      destinationKeys: ["meta:messenger:1", "meta:messenger:2"],
    })
    expect(sessionStorage.getItem("conversions-bulk-targets:ws-1")).toBeNull()
  })

  test("a destination that rejects the rules is reported and only it is retried, keeping the choice until all took them", async () => {
    sessionStorage.setItem(
      "conversions-bulk-targets:ws-1",
      JSON.stringify([
        "meta:messenger:1",
        "meta:messenger:2",
        "meta:messenger:3",
      ]),
    )
    mocks.searchParams.value = new URLSearchParams(
      "capiConnect=batch&connected=2&failed=1",
    )
    mocks.suggestions.value = {
      isPending: false,
      isError: false,
      data: { data: [{ eventType: "lead", origin: "workspace" }] },
    }
    mocks.batchCreate
      .mockResolvedValueOnce({
        data: {
          results: [
            { destinationKey: "meta:messenger:1", status: "created" },
            {
              destinationKey: "meta:messenger:2",
              status: "rejected",
              error: { code: "invalidRule" },
            },
            {
              destinationKey: "meta:messenger:3",
              status: "rejected",
              error: { code: "destinationNotConnected" },
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        data: {
          results: [{ destinationKey: "meta:messenger:2", status: "created" }],
        },
      })
    render(<BulkConnectResult onShowFailed={vi.fn()} />)
    const press = async (label: string) =>
      await act(() => {
        Array.from(container.querySelectorAll("button"))
          .find((button) => button.textContent?.includes(label))
          ?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      })
    click(
      Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === "conversions.bulk.result.preview",
      ),
    )

    await press("conversions.bulk.result.apply:")

    expect(container.textContent).toContain(
      'conversions.bulk.result.applyFailed:{"count":1}',
    )
    expect(
      sessionStorage.getItem("conversions-bulk-targets:ws-1"),
    ).not.toBeNull()

    await press("actions.retry")

    expect(mocks.batchCreate).toHaveBeenLastCalledWith("ws-1", {
      rule: { eventType: "lead" },
      destinationKeys: ["meta:messenger:2"],
    })
    expect(sessionStorage.getItem("conversions-bulk-targets:ws-1")).toBeNull()
  })

  test("without rules from other destinations the apply step is not offered", () => {
    mocks.searchParams.value = new URLSearchParams(
      "capiConnect=batch&connected=2&failed=0",
    )
    mocks.suggestions.value = {
      isPending: false,
      isError: false,
      data: { data: [{ eventType: "lead", origin: "starter" }] },
    }

    render(<BulkConnectResult onShowFailed={vi.fn()} />)

    expect(container.textContent).not.toContain("applyPrompt")
  })
})
