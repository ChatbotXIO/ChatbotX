// @vitest-environment jsdom

import { act, cloneElement, type ReactElement, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

const mocks = vi.hoisted(() => ({
  params: { value: {} as Record<string, string | null> },
  setParam: vi.fn(),
  list: {
    value: {
      isPending: false,
      isError: false,
      isFetchingNextPage: false,
      hasNextPage: false,
      data: undefined as unknown,
      refetch: vi.fn(),
      fetchNextPage: vi.fn(),
    },
  },
  lastListInput: { value: undefined as unknown },
  overview: { value: { data: undefined as unknown } },
  onResult: { value: undefined as undefined | (() => void) },
  invalidate: vi.fn(),
  whatsappSession: {
    value: undefined as
      | undefined
      | {
          restored: unknown
          options: {
            onChanged: () => void
            clearParams?: readonly string[]
          }
        },
  },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({ number: String, dateTime: () => "date" }),
}))
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string
    children?: ReactNode
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))
vi.mock("nuqs", () => ({
  parseAsString: { withDefault: () => ({ defaultValue: "" }) },
  parseAsStringEnum: () => ({
    withDefault: (value: string) => ({ defaultValue: value }),
  }),
  useQueryState: (name: string, parser?: { defaultValue?: string }) => [
    mocks.params.value[name] ?? parser?.defaultValue ?? null,
    (value: string | null) => mocks.setParam(name, value),
  ],
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/inboxes/hooks/use-inbox-avatars", () => ({
  useInboxAvatars: () => new Map(),
}))
vi.mock("@/hooks/use-debounced-value", () => ({
  useDebouncedValue: (value: string) => value,
}))
vi.mock(
  "@/features/integration-whatsapp/hooks/use-whatsapp-session-toast",
  () => ({
    useWhatsappSessionToast: (
      restored: unknown,
      options: {
        onChanged: () => void
        clearParams?: readonly string[]
      },
    ) => {
      mocks.whatsappSession.value = { restored, options }
    },
  }),
)
vi.mock("@/hooks/use-capi-connect-result", () => ({
  useCapiConnectResult: (callback: () => void) => {
    mocks.onResult.value = callback
  },
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useConversionDestinations: (input: unknown) => {
    mocks.lastListInput.value = input
    return mocks.list.value
  },
  useDestinationCounts: () => mocks.overview.value,
  useInvalidateConversions: () => mocks.invalidate,
}))
vi.mock("@chatbotx.io/ui/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuTrigger: ({ render }: { render: ReactElement }) => render,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <div role="menu">{children}</div>
  ),
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({
    children,
    onClick,
    disabled,
    render,
    variant,
  }: {
    children: ReactNode
    onClick?: () => void
    disabled?: boolean
    render?: ReactElement<{ role?: string }>
    variant?: string
  }) =>
    render ? (
      cloneElement(render, { role: "menuitem" }, children)
    ) : (
      <button
        data-variant={variant}
        disabled={disabled}
        onClick={onClick}
        role="menuitem"
        type="button"
      >
        {children}
      </button>
    ),
}))
vi.mock(
  "@/features/meta-conversions/components/capi-disconnect-dialog",
  () => ({
    CapiDisconnectDialog: ({
      featureLabel,
      controlled,
    }: {
      featureLabel: string
      controlled?: { open: boolean }
    }) => (
      <div data-open={controlled?.open} data-testid="disconnect-dialog">
        {featureLabel}
      </div>
    ),
  }),
)
vi.mock("@/features/conversions/lib/capi-channel-actions", () => ({
  disconnectActions: { messenger: {}, instagram: {}, whatsapp: {} },
}))
vi.mock("@/features/conversions/components/send-event-dialog", () => ({
  SendEventDialog: ({ destinationKey }: { destinationKey: string }) => (
    <div data-testid="send-dialog">{destinationKey}</div>
  ),
}))
vi.mock("@/features/conversions/components/destination-drawer", () => ({
  DestinationDrawer: ({ destinationKey }: { destinationKey: string }) => (
    <div data-testid="drawer">{destinationKey}</div>
  ),
}))
vi.mock("@/features/conversions/components/edit-destination-dialog", () => ({
  EditDestinationDialog: ({
    destinationKey,
    whatsappReturnParams,
  }: {
    destinationKey: string
    whatsappReturnParams: Record<string, string>
  }) => (
    <div
      data-return={JSON.stringify(whatsappReturnParams)}
      data-testid="edit-dialog"
    >
      {destinationKey}
    </div>
  ),
}))
vi.mock("@/features/conversions/components/setup-wizard", () => ({
  SetupWizard: ({
    destinationKey,
    step,
  }: {
    destinationKey: string
    step: string | null
  }) => <div data-testid="wizard">{`${destinationKey}|${step}`}</div>,
}))

// The lead status section has its own test (ads-lead-signals-ui).
vi.mock("@/features/conversions/components/lead-status-section", () => ({
  LeadStatusSection: () => null,
}))
vi.mock("@/features/conversions/components/bulk-connect-bar", () => ({
  BulkConnectBar: () => null,
  BulkSelectCheckbox: () => null,
}))
vi.mock("@/features/conversions/components/bulk-connect-result", () => ({
  BulkConnectResult: () => null,
}))

const { DestinationsView } = await import(
  "@/features/conversions/components/destinations-view"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const row = (
  key: string,
  classification: string,
  extra: Record<string, unknown> = {},
) => ({
  destinationKey: key,
  platform: "meta",
  channel: "messenger",
  integrationId: key,
  name: `Name ${key}`,
  subtitle: null,
  adCustomers30d: 3,
  lifetime: { sent: 5, failed: 1 },
  autoSendRules: { enabled: 1, total: 2 },
  lastSentAt: null,
  setup: {
    classification,
    stage: null,
    steps: [
      {
        key: "connect",
        status: "done",
        required: true,
        reasonCode: null,
        fixAction: null,
      },
    ],
  },
  ...extra,
})

const whatsapp = {
  settings: null,
}
const access = makeConversionsAccess()

describe("DestinationsView", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.params.value = {}
    mocks.list.value = {
      isPending: false,
      isError: false,
      isFetchingNextPage: false,
      hasNextPage: false,
      data: { pages: [{ data: [row("a", "ready")], nextCursor: null }] },
      refetch: vi.fn(),
      fetchNextPage: vi.fn(),
    }
    mocks.overview.value = {
      data: {
        ready: 8,
        needsAttention: 2,
        setupNotFinished: 3,
        notConnected: 7,
      },
    }
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (
    overrides = access,
    whatsappCapiResult?: Parameters<
      typeof DestinationsView
    >[0]["whatsappCapiResult"],
  ) => {
    act(() => {
      root.render(
        <ConversionsAccessProvider access={overrides}>
          <DestinationsView
            whatsapp={whatsapp}
            whatsappCapiResult={whatsappCapiResult}
          />
        </ConversionsAccessProvider>,
      )
    })
  }

  test("chip counts mirror the server classification counts, each destination counted once", () => {
    render()
    const chips = Array.from(
      container.querySelectorAll("button[aria-pressed]"),
    ).map((chip) => chip.textContent)
    expect(chips).toContain("conversions.destinations.chips.all20")
    expect(chips).toContain("conversions.status.ready8")
    expect(chips).toContain("conversions.status.needsAttention2")
    expect(chips).toContain("conversions.status.notConnected7")
    // Waiting and unavailable are empty, so they are not offered.
    expect(
      chips.some((chip) => chip?.includes("conversions.status.waiting")),
    ).toBe(false)
  })

  test("the selected chip filters the list by that classification, the Google chip by platform", () => {
    mocks.params.value = { classification: "needsAttention" }
    render()
    expect(mocks.lastListInput.value).toMatchObject({
      classification: "needsAttention",
      sort: "operational",
    })

    mocks.params.value = { classification: "google" }
    render()
    expect(mocks.lastListInput.value).toMatchObject({ platform: "google" })
  })

  test("a skeleton shows while loading, never the empty text", () => {
    mocks.list.value = { ...mocks.list.value, isPending: true, data: undefined }
    render()
    expect(container.textContent).not.toContain(
      "conversions.destinations.empty.title",
    )
    expect(container.textContent).not.toContain(
      "conversions.destinations.filteredEmpty",
    )
  })

  test("first use shows one CTA, a filtered empty shows Clear filters", () => {
    mocks.list.value = {
      ...mocks.list.value,
      data: { pages: [{ data: [], nextCursor: null }] },
    }
    render()
    expect(container.textContent).toContain(
      "conversions.destinations.empty.title",
    )
    expect(container.textContent).toContain(
      "conversions.destinations.empty.cta",
    )

    mocks.params.value = { classification: "needsAttention" }
    render()
    expect(container.textContent).toContain(
      "conversions.destinations.filteredEmpty",
    )
    const clear = Array.from(container.querySelectorAll("button")).find(
      (button) =>
        button.textContent?.includes("conversions.destinations.clearFilters"),
    )
    act(() => clear?.click())
    expect(mocks.setParam).toHaveBeenCalledWith("classification", null)
    expect(mocks.setParam).toHaveBeenCalledWith("q", null)
  })

  const classificationOf = (reasonCode: string | null) => {
    if (reasonCode === "notConnected") {
      return "notConnected"
    }
    return reasonCode ? "needsAttention" : "ready"
  }
  // The server pairs every reason with its fix; the ones these tests read.
  const fixOf: Record<string, string> = {
    notConnected: "connect",
    connectFailed: "retryConnect",
    reconnect: "reconnect",
    testModeOn: "turnOffTestMode",
  }
  const stepped = (reasonCode: string | null, stage: string | null = null) => ({
    classification: classificationOf(reasonCode),
    stage,
    steps: [
      {
        key: "connect",
        status: reasonCode ? "actionNeeded" : "done",
        required: true,
        reasonCode,
        fixAction: reasonCode ? (fixOf[reasonCode] ?? null) : null,
      },
    ],
  })
  const items = (name: string) =>
    Array.from(
      Array.from(container.querySelectorAll("tbody tr"))
        .find((tableRow) => tableRow.textContent?.includes(name))
        ?.querySelectorAll('[role="menuitem"]') ?? [],
    ).map((item) => item.textContent)
  const menuItem = (label: string) =>
    Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((candidate) => candidate.textContent?.includes(label))

  test("the Actions column is a labelled ⋯ menu per row", () => {
    render()

    expect(container.textContent).toContain("actions.actions")
    const trigger = container.querySelector("tbody button .sr-only")
    expect(trigger?.textContent).toContain(
      "conversions.destinations.actions.menu",
    )
  })

  test("a connected row's menu: Edit connection, Add sending rule, Disconnect; Continue setup only while setup is unfinished", () => {
    mocks.list.value = {
      ...mocks.list.value,
      data: {
        pages: [
          {
            data: [
              row("done", "ready", { setup: stepped(null) }),
              row("todo", "setupNotFinished", {
                setup: stepped(null, "whenToSend"),
              }),
            ],
            nextCursor: null,
          },
        ],
      },
    }
    render({ ...access, isSuperAdmin: true })

    expect(items("Name done")).toEqual([
      "conversions.events.viewAll",
      "conversions.destinations.actions.edit",
      "conversions.events.sendEvent",
      "conversions.destinations.actions.addRule",
      "actions.disconnect",
    ])
    expect(items("Name todo")).toEqual([
      "conversions.events.viewAll",
      "conversions.destinations.actions.edit",
      "conversions.events.sendEvent",
      "conversions.destinations.actions.addRule",
      "conversions.destinations.actions.continueSetup",
      "actions.disconnect",
    ])
  })

  test("Edit connection opens the edit dialog, Add sending rule and Continue setup open the wizard at the right step", () => {
    mocks.list.value = {
      ...mocks.list.value,
      data: {
        pages: [
          {
            data: [
              row("todo", "setupNotFinished", {
                setup: stepped(null, "whenToSend"),
              }),
            ],
            nextCursor: null,
          },
        ],
      },
    }
    mocks.params.value = { destination: "todo" }
    render({ ...access, isSuperAdmin: true })

    act(() => menuItem("actions.edit")?.click())
    expect(
      container.querySelector('[data-testid="edit-dialog"]')?.textContent,
    ).toBe("todo")

    act(() => menuItem("actions.addRule")?.click())
    expect(mocks.setParam).toHaveBeenCalledWith("destination", "todo")
    expect(container.querySelector('[data-testid="wizard"]')?.textContent).toBe(
      "todo|whenToSend",
    )

    act(() => menuItem("actions.continueSetup")?.click())
    expect(container.querySelector('[data-testid="wizard"]')?.textContent).toBe(
      "todo|null",
    )
  })

  test("Send event opens the dialog locked to that destination; View events links to its events", () => {
    render({ ...access, isSuperAdmin: true })

    const viewEvents = menuItem("events.viewAll")
    expect(viewEvents?.getAttribute("href")).toBe(
      "/space/ws-1/conversions/events?destination=a",
    )
    act(() => menuItem("conversions.events.sendEvent")?.click())
    expect(
      container.querySelector('[data-testid="send-dialog"]')?.textContent,
    ).toBe("a")
  })

  test("a member without permission sees Send event disabled with the reason", () => {
    render({ ...access, canSend: false })

    expect(menuItem("conversions.events.sendEvent")?.disabled).toBe(true)
    expect(menuItem("conversions.events.sendEvent")?.textContent).toContain(
      "conversions.disabled.noPermission",
    )
  })

  test("Disconnect is destructive and asks first through the disconnect dialog", () => {
    render({ ...access, isSuperAdmin: true })

    const disconnect = menuItem("actions.disconnect")
    expect(disconnect?.getAttribute("data-variant")).toBe("destructive")
    expect(
      container.querySelector('[data-testid="disconnect-dialog"]'),
    ).toBeNull()
    act(() => disconnect?.click())
    expect(
      container.querySelector('[data-testid="disconnect-dialog"]')?.textContent,
    ).toContain("Name a")
  })

  test("a member without permission sees Add sending rule and Disconnect disabled with the reason", () => {
    render({ ...access, canSend: false })

    expect(menuItem("actions.addRule")?.disabled).toBe(true)
    expect(menuItem("actions.addRule")?.textContent).toContain(
      "conversions.disabled.noPermission",
    )
    expect(menuItem("actions.disconnect")?.disabled).toBe(true)
    expect(menuItem("actions.disconnect")?.textContent).toContain(
      "conversions.disabled.superAdminRequired",
    )
    // Editing stays open: the dialog gates each control itself.
    expect(menuItem("actions.edit")?.disabled).toBe(false)
  })

  test("an expired trial disables Add sending rule but still allows Disconnect for an admin", () => {
    render({ ...access, isSuperAdmin: true, isExpired: true })

    expect(menuItem("actions.addRule")?.textContent).toContain(
      "conversions.disabled.expired",
    )
    expect(menuItem("actions.addRule")?.disabled).toBe(true)
    expect(menuItem("actions.disconnect")?.disabled).toBe(false)
  })

  test("a reconnect-needed row has the connected menu; failed-first-connect and Google rows do not", () => {
    mocks.list.value = {
      ...mocks.list.value,
      data: {
        pages: [
          {
            data: [
              row("re", "needsAttention", {
                setup: stepped("reconnect", "connect"),
              }),
              row("ff", "needsAttention", {
                setup: stepped("connectFailed", "connect"),
              }),
              row("googleAds:1", "ready", {
                platform: "google",
                channel: null,
                lifetime: null,
              }),
            ],
            nextCursor: null,
          },
        ],
      },
    }
    render({ ...access, isSuperAdmin: true })

    expect(items("Name re")).toContain("conversions.destinations.actions.edit")
    expect(items("Name re")).toContain("actions.disconnect")
    expect(items("Name ff")).toEqual(["actions.retry"])
    expect(items("Name googleAds:1")).toEqual([
      "conversions.destinations.openGoogleSettings",
      "conversions.events.viewAll",
    ])

    render({ ...access, canManageAds: false })
    expect(items("Name googleAds:1")).toEqual(["conversions.events.viewAll"])
  })

  test("a destination without rules shows — in Auto send, with no button in the cell", () => {
    mocks.list.value = {
      ...mocks.list.value,
      data: {
        pages: [
          {
            data: [
              row("a", "ready", { autoSendRules: { enabled: 0, total: 0 } }),
            ],
            nextCursor: null,
          },
        ],
      },
    }
    render()

    // Auto send is the third cell from the end, before last sent and Actions.
    const cell = Array.from(container.querySelectorAll("tbody tr td")).at(-3)
    expect(cell?.textContent).toBe("—")
    expect(cell?.querySelector("button")).toBeNull()
  })

  test("the selected chip is the one pressed", () => {
    mocks.params.value = { classification: "needsAttention" }
    render()

    const pressed = Array.from(
      container.querySelectorAll('button[aria-pressed="true"]'),
    ).map((chip) => chip.textContent)
    expect(pressed).toEqual(["conversions.status.needsAttention2"])
  })

  const connectButton = () =>
    Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        'tbody button:not([role="menuitem"])',
      ),
    ).find((button) => button.textContent === "actions.connect")

  test("an unconnected row shows Connect under its status, opening the wizard at step 1, disabled with its reason unless the member is a super admin", () => {
    mocks.list.value = {
      ...mocks.list.value,
      data: {
        pages: [
          {
            data: [
              row("n", "notConnected", {
                setup: stepped("notConnected", "connect"),
              }),
            ],
            nextCursor: null,
          },
        ],
      },
    }
    render()
    expect(connectButton()?.disabled).toBe(true)
    // The row button itself says why, to assistive technology and as a tooltip.
    const describedBy = connectButton()?.getAttribute("aria-describedby")
    expect(describedBy).toBeTruthy()
    expect(container.querySelector(`[id="${describedBy}"]`)?.textContent).toBe(
      "conversions.disabled.superAdminRequired",
    )
    expect(connectButton()?.parentElement?.getAttribute("title")).toBe(
      "conversions.disabled.superAdminRequired",
    )
    expect(menuItem("actions.connect")?.textContent).toContain(
      "conversions.disabled.superAdminRequired",
    )

    mocks.params.value = { destination: "n" }
    render({ ...access, isSuperAdmin: true })
    expect(connectButton()?.disabled).toBe(false)
    expect(connectButton()?.textContent).not.toContain("Conversions API")
    act(() => connectButton()?.click())
    expect(container.querySelector('[data-testid="wizard"]')?.textContent).toBe(
      "n|connect",
    )

    render({ ...access, isSuperAdmin: true, isExpired: true })
    expect(connectButton()?.disabled).toBe(true)
    expect(menuItem("actions.connect")?.textContent).toContain(
      "conversions.disabled.expired",
    )
  })

  test("a destination whose connect failed is highlighted with its reason and a single Retry under its status, read from the setup state", () => {
    mocks.list.value = {
      ...mocks.list.value,
      data: {
        pages: [
          {
            data: [
              row("f", "needsAttention", {
                setup: stepped("connectFailed", "connect"),
              }),
              row("ok", "ready"),
            ],
            nextCursor: null,
          },
        ],
      },
    }

    render({ ...access, isSuperAdmin: true })

    const failed = container.querySelectorAll("tr[data-connect-failed]")
    expect(failed).toHaveLength(1)
    expect(failed[0]?.textContent).toContain(
      "conversions.reasonHelp.connectFailed",
    )
    const retry = Array.from(
      failed[0]?.querySelectorAll('button:not([role="menuitem"])') ?? [],
    ).filter((button) => button.textContent === "conversions.fix.retryConnect")
    expect(retry).toHaveLength(1)
  })

  test("a Google row is read-only: no Connect, a menu link to Google Ads settings", () => {
    mocks.list.value = {
      ...mocks.list.value,
      data: {
        pages: [
          {
            data: [
              row("googleAds:1", "notConnected", {
                platform: "google",
                channel: null,
                lifetime: null,
              }),
            ],
            nextCursor: null,
          },
        ],
      },
    }
    render({ ...access, isSuperAdmin: true })
    expect(connectButton()).toBeUndefined()
    expect(
      container.querySelector(
        'a[href="/space/ws-1/ads/connections/google-ads"]',
      ),
    ).not.toBeNull()
  })

  test("the deep link opens the drawer; with a step it opens the wizard; invalid values are ignored", () => {
    mocks.params.value = { destination: "meta:messenger:1" }
    render()
    expect(container.querySelector('[data-testid="drawer"]')?.textContent).toBe(
      "meta:messenger:1",
    )
    expect(document.querySelector('[data-testid="wizard"]')).toBeNull()
    act(() => root.unmount())

    root = createRoot(container)
    mocks.params.value = { destination: "meta:messenger:1", step: "live" }
    render()
    expect(container.querySelector('[data-testid="wizard"]')?.textContent).toBe(
      "meta:messenger:1|live",
    )
    act(() => root.unmount())

    root = createRoot(container)
    mocks.params.value = { destination: "", step: "nope" }
    render()
    expect(container.querySelector('[data-testid="drawer"]')).toBeNull()
    expect(container.querySelector('[data-testid="wizard"]')).toBeNull()
  })

  test("after the OAuth return the state is reloaded and the open wizard drops its step to the first unfinished one", () => {
    mocks.params.value = { destination: "meta:messenger:1", step: "connect" }
    render()
    expect(container.querySelector('[data-testid="wizard"]')?.textContent).toBe(
      "meta:messenger:1|connect",
    )

    act(() => mocks.onResult.value?.())
    expect(mocks.invalidate).toHaveBeenCalled()
    expect(container.querySelector('[data-testid="wizard"]')?.textContent).toBe(
      "meta:messenger:1|null",
    )
  })

  test.each([
    "completed",
    "failed",
  ])("a WhatsApp CAPI return (%s) only reloads: the wizard keeps its step, and its surface params go", () => {
    mocks.params.value = { destination: "meta:whatsapp:1", step: "connect" }
    render()
    const options = mocks.whatsappSession.value?.options
    expect(options?.clearParams).toEqual(["edit", "step"])
    act(() => options?.onChanged())
    expect(mocks.invalidate).toHaveBeenCalled()
    expect(container.querySelector('[data-testid="wizard"]')?.textContent).toBe(
      "meta:whatsapp:1|connect",
    )
  })

  test.each([
    [
      "the table",
      { edit: "meta:whatsapp:1" },
      { edit: "meta:whatsapp:1" },
      null,
    ],
    [
      "the drawer",
      { destination: "meta:whatsapp:1", edit: "meta:whatsapp:1" },
      { edit: "meta:whatsapp:1", destination: "meta:whatsapp:1" },
      "drawer",
    ],
    [
      "the wizard",
      {
        destination: "meta:whatsapp:1",
        step: "connect",
        edit: "meta:whatsapp:1",
      },
      {
        edit: "meta:whatsapp:1",
        destination: "meta:whatsapp:1",
        step: "connect",
      },
      "wizard",
    ],
  ])("a WhatsApp CAPI return reopens the Edit dialog over %s, and keeps that surface for the next connect", (_name, params, returnParams, underneath) => {
    mocks.params.value = params
    render(access, { status: "failed", result: null, returnUrl: "" })
    const dialog = container.querySelector('[data-testid="edit-dialog"]')
    expect(dialog?.textContent).toBe("meta:whatsapp:1")
    expect(JSON.parse(dialog?.getAttribute("data-return") ?? "{}")).toEqual(
      returnParams,
    )
    expect(container.querySelector('[data-testid="drawer"]') !== null).toBe(
      underneath === "drawer",
    )
    expect(container.querySelector('[data-testid="wizard"]') !== null).toBe(
      underneath === "wizard",
    )
  })

  test("an edit parameter without a restored WhatsApp result opens nothing", () => {
    mocks.params.value = { edit: "meta:whatsapp:1" }
    render()
    expect(container.querySelector('[data-testid="edit-dialog"]')).toBeNull()
  })

  test("a list error shows Retry instead of rows", () => {
    const refetch = vi.fn()
    mocks.list.value = {
      ...mocks.list.value,
      isError: true,
      data: undefined,
      refetch,
    }
    render()
    const retry = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("actions.retry"),
    )
    act(() => retry?.click())
    expect(refetch).toHaveBeenCalled()
  })

  test("Add destination offers the not-connected destinations and opens the wizard at step 1 for the chosen one", () => {
    mocks.list.value = {
      ...mocks.list.value,
      data: {
        pages: [{ data: [row("n1", "notConnected")], nextCursor: null }],
      },
    }
    render()
    const add = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("conversions.destinations.add"),
    )
    act(() => add?.click())

    expect(mocks.lastListInput.value).toMatchObject({
      classification: "notConnected",
      platform: "meta",
    })
    const choice = Array.from(document.querySelectorAll("li button")).find(
      (button) => button.textContent?.includes("Name n1"),
    )
    act(() => (choice as HTMLButtonElement).click())
    // The chosen destination goes into the link (`?destination=`) and the dialog closes.
    expect(mocks.setParam).toHaveBeenCalledWith("destination", "n1")
    expect(document.querySelector("li button")).toBeNull()
  })

  test("the Actions column holds only the menu; a never-connected row shows — instead of zero counts", () => {
    mocks.list.value = {
      ...mocks.list.value,
      data: {
        pages: [
          {
            data: [
              row("n", "notConnected", {
                setup: stepped("notConnected", "connect"),
                lifetime: { sent: 0, failed: 0 },
                autoSendRules: { enabled: 0, total: 0 },
              }),
            ],
            nextCursor: null,
          },
        ],
      },
    }
    render({ ...access, isSuperAdmin: true })

    const cells = Array.from(container.querySelectorAll("tbody tr td"))
    const actions = cells.at(-1)
    expect(
      actions?.querySelectorAll('button:not([role="menuitem"])'),
    ).toHaveLength(1)
    // Sent, failed, Auto send and last sent.
    expect(cells.slice(-5, -1).map((cell) => cell.textContent)).toEqual([
      "—",
      "—",
      "—",
      "—",
    ])
  })

  test("a working connection reads Connected in green with the next step as a suggestion; any other state reads as before", () => {
    const connectStep = {
      key: "connect",
      status: "done",
      required: true,
      reasonCode: null,
      fixAction: null,
    }
    mocks.list.value = {
      ...mocks.list.value,
      data: {
        pages: [
          {
            data: [
              row("c", "setupNotFinished", {
                setup: {
                  classification: "setupNotFinished",
                  stage: "whenToSend",
                  steps: [
                    connectStep,
                    {
                      ...connectStep,
                      key: "whenToSend",
                      status: "actionNeeded",
                      reasonCode: "noSendingSource",
                      fixAction: "addRule",
                    },
                  ],
                },
              }),
              row("r", "needsAttention", { setup: stepped("reconnect") }),
              row("n", "notConnected", {
                setup: stepped("notConnected", "connect"),
              }),
            ],
            nextCursor: null,
          },
        ],
      },
    }
    render({ ...access, isSuperAdmin: true })

    const status = Array.from(container.querySelectorAll("tbody tr")).map(
      (tableRow) => tableRow.querySelectorAll("td")[2],
    )
    expect(status.map((cell) => cell?.textContent)).toEqual([
      "metaConversions.connectedconversions.destinations.suggestionconversions.fix.addRule",
      "conversions.outcome.reconnectconversions.fix.reconnect",
      "conversions.status.notConnectedactions.connect",
    ])
    expect(
      status[0]?.querySelector('[aria-hidden="true"]')?.className,
    ).toContain("emerald")
  })
})
