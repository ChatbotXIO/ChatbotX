import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { ConnectPickerItem } from "@/features/channel-connect/lib/picker-items"
import { CONNECT_CHANNEL_REGISTRY } from "@/features/channel-connect/lib/registry"

/** Echoes the key back so assertions never depend on the English copy. */
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const { mockCancelSession } = vi.hoisted(() => ({
  mockCancelSession: vi.fn(),
}))

const { mockPush, mockConnectViaApi, mockConnectManyDialog, mockSetCoexist } =
  vi.hoisted(() => ({
    mockPush: vi.fn(),
    mockConnectViaApi: vi.fn(),
    mockConnectManyDialog: vi.fn((_props: { items: unknown[] }) => null),
    mockSetCoexist: vi.fn(),
  }))

/** Marks anchors rendered by `next/link`, so a test can tell them from plain ones. */
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...rest
  }: {
    children: React.ReactNode
    href: string
  }) => (
    <a data-next-link="" href={href} {...rest}>
      {children}
    </a>
  ),
}))

// Leaving the picker cancels its own connect session through the public API.
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    connectSessionsAPI: { cancelConnectSessionAPI: mockCancelSession },
  },
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}))

// The real action module is a "use server" file that imports the database
// client and business services — unnecessary (and unsafe) to load for a
// component test. Mocked as a direct next-safe-action-style call: resolves
// to `{ data }` / `{ serverError }`, never rejects.
vi.mock("@/features/channel-connect/lib/connect-client", () => ({
  connectViaApi: mockConnectViaApi,
}))

// The batch dialog and the coexist popup are unit-tested at the shared
// `channel-connect` level (`connect-many-dialog.test.tsx`,
// `use-connect-flow.test.tsx`) — here they're capture stubs so this file can
// assert each picker wrapper hands them exactly the right props without
// re-rendering their (heavy) internals.
vi.mock("@/features/channel-connect/components/connect-many-dialog", () => ({
  ConnectManyDialog: mockConnectManyDialog,
}))
vi.mock("@/features/channel-connect/lib/coexist-client", () => ({
  setCoexist: mockSetCoexist,
  coexistUnavailable: (t: (key: string) => string) => ({
    ok: false,
    text: t("coexist.errors.unknown"),
    reported: false,
  }),
}))

// jsdom ships no ResizeObserver/PointerEvent constructors; Base UI's
// checkbox measures/dispatches through them even when nothing is clicked.
if (typeof globalThis.PointerEvent === "undefined") {
  class PointerEventPolyfill extends MouseEvent {
    constructor(type: string, params: MouseEventInit = {}) {
      super(type, params)
    }
  }
  Object.assign(globalThis, { PointerEvent: PointerEventPolyfill })
}
Object.assign(globalThis, {
  ResizeObserver: class {
    observe = vi.fn()
    unobserve = vi.fn()
    disconnect = vi.fn()
  },
})

const { MessengerPages } = await import(
  "@/features/integration-messenger/components/messenger-pages"
)
const { SelectFacebookAccounts } = await import(
  "@/features/integration-instagram/components/select-facebook-accounts"
)

const selectableItem: ConnectPickerItem = {
  id: "item-selectable",
  name: "Selectable Item",
  secondary: "item-selectable",
}

type PickerConfig = {
  /** The real wrapper component under test. */
  name: string
  channel: "messenger" | "instagram"
  /** The payload key the wrapper's connect call carries the picked id in. */
  idField: "pageId" | "igId"
  settingsPath: string
  /** The "Add more" start route; `addMoreLabel` is its registry label. */
  addMoreHref: string
  /** Fields the coexist call carries beyond the shared ones. */
  coexistExtra: Record<string, unknown>
  render: (items: ConnectPickerItem[]) => React.ReactNode
}

const pickers: PickerConfig[] = [
  {
    name: "MessengerPages",
    channel: "messenger",
    idField: "pageId",
    settingsPath: "/space/ws-1/settings/channels/messenger",
    addMoreHref:
      "/channels/create/messenger?workspaceId=ws-1&forceOAuth=1&replacesSession=session-1",
    coexistExtra: { aiReadsSyncedHistory: false },
    render: (items) => (
      <MessengerPages
        canAddMorePages
        items={items}
        sessionId="session-1"
        workspaceId="ws-1"
      />
    ),
  },
  {
    name: "SelectFacebookAccounts",
    channel: "instagram",
    idField: "igId",
    settingsPath: "/space/ws-1/settings/channels/instagram",
    addMoreHref:
      "/channels/instagram-facebook?workspaceId=ws-1&forceOAuth=1&replacesSession=session-1",
    coexistExtra: {},
    render: (items) => (
      <SelectFacebookAccounts
        items={items}
        provider="instagramFacebook"
        sessionId="session-1"
        workspaceId="ws-1"
      />
    ),
  },
]

describe.each(pickers)("$name", (picker) => {
  const { channel } = picker
  const registry = CONNECT_CHANNEL_REGISTRY[channel]
  const labels = {
    alreadyConnected: `${channel}.selectPage.alreadyConnectedNote`,
    tryAgain: registry.tryAgainKey,
    emptyTitle: registry.emptyTitleKey,
    addMore: "channels.connectMany.addMorePages",
  }
  // A generic disabled row, standing in for any non-selectable account.
  const disabledItem: ConnectPickerItem = {
    id: "item-disabled",
    name: "Disabled Item",
    secondary: "item-disabled",
    disabled: true,
    disabledReason: labels.alreadyConnected,
  }

  let container: HTMLDivElement
  let root: Root

  const mockAssign = vi.fn()
  const realLocation = window.location

  /** Clicks and returns the event, so a test can read `defaultPrevented`. */
  const click = (element: Element | undefined, init: MouseEventInit = {}) => {
    const event = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      ...init,
    })
    act(() => {
      element?.dispatchEvent(event)
    })
    return event
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockCancelSession.mockResolvedValue(undefined)
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...realLocation, assign: mockAssign },
    })
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: realLocation,
    })
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const renderPicker = (items: ConnectPickerItem[]) => {
    act(() => {
      root.render(picker.render(items))
    })
  }

  const buttons = () => Array.from(container.querySelectorAll("button"))
  const checkboxes = () =>
    Array.from(container.querySelectorAll<HTMLElement>('[role="checkbox"]'))
  const continueButton = () =>
    buttons().find((button) => button.textContent?.includes("actions.continue"))
  const cancelButton = () =>
    buttons().find((button) => button.textContent?.includes("actions.cancel"))
  const addMore = () =>
    buttons().find((button) => button.textContent === labels.addMore)
  const linkByText = (text: string) =>
    Array.from(container.querySelectorAll("a")).find(
      (link) => link.textContent === text,
    )
  const isDisabled = (element?: HTMLElement) =>
    element?.hasAttribute("disabled") ||
    element?.getAttribute("aria-disabled") === "true"

  /** Ticks the first row, optionally flips its coexist switch, and presses Continue. */
  const submitFirstRow = async (options: { coexist?: boolean } = {}) => {
    const [, firstRow] = checkboxes()
    await act(async () => {
      firstRow?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await Promise.resolve()
    })
    if (options.coexist) {
      const rowSwitch = container.querySelector<HTMLElement>('[role="switch"]')
      await act(async () => {
        rowSwitch?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
        await Promise.resolve()
      })
    }
    await act(async () => {
      continueButton()?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      )
      await Promise.resolve()
      await Promise.resolve()
    })
  }

  const connectedOutcome = (override: Record<string, unknown> = {}) => ({
    kind: "outcome",
    outcome: {
      sourceId: selectableItem.id,
      name: selectableItem.name,
      status: "connected",
      coexistEligible: false,
      ...override,
    },
  })

  test("renders a disabled checkbox with its reason for a disabled row alongside an enabled one", () => {
    renderPicker([selectableItem, disabledItem])

    // First checkbox is the shared select-all header; row checkboxes follow.
    const rows = checkboxes().slice(1)
    expect(rows).toHaveLength(2)
    expect(isDisabled(rows[0])).toBe(false)
    expect(isDisabled(rows[1])).toBe(true)
    expect(container.textContent).toContain(labels.alreadyConnected)
  })

  test("keeps continue disabled and offers no selectable row when every account is unavailable", () => {
    renderPicker([disabledItem])

    const rows = checkboxes().slice(1)
    expect(rows).toHaveLength(1)
    expect(isDisabled(rows[0])).toBe(true)
    expect(continueButton()?.hasAttribute("disabled")).toBe(true)
  })

  test("renders the empty alert with no checkboxes when there are zero items", () => {
    renderPicker([])

    expect(container.textContent).toContain(labels.emptyTitle)
    expect(checkboxes()).toHaveLength(0)
  })

  test("submitting a single selected item posts only its session and id to the channel's own connect route — no token, no workspaceId", async () => {
    // Eligible for coexist, but the sync-history switch stays off.
    mockConnectViaApi.mockResolvedValue(
      connectedOutcome({ coexistEligible: true, integrationId: "int-1" }),
    )
    renderPicker([selectableItem, disabledItem])

    await submitFirstRow()

    expect(mockConnectViaApi).toHaveBeenCalledTimes(1)
    expect(mockConnectViaApi.mock.calls[0]?.[0]).toMatchObject({
      // The registry entry itself: it carries the typed oRPC procedure, so
      // identity is what pins the channel, not a URL string.
      route: registry.connectRoute,
      body: { sessionId: "session-1", [picker.idField]: selectableItem.id },
    })
    expect(
      Object.keys(mockConnectViaApi.mock.calls[0]?.[0]?.body ?? {}),
    ).toEqual(["sessionId", picker.idField])

    await vi.waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith(picker.settingsPath)
    })
    expect(mockSetCoexist).not.toHaveBeenCalled()
  })

  test("a disabled row renders no coexist switch, only the selectable one does", () => {
    renderPicker([selectableItem, disabledItem])

    const switches = Array.from(
      container.querySelectorAll<HTMLElement>('[role="switch"]'),
    )
    expect(switches).toHaveLength(1)
    expect(switches[0]?.getAttribute("aria-label")).toBe(
      "channels.connectMany.stepCoexist — Selectable Item",
    )
  })

  test("a single row whose sync-history switch is on runs the coexist call before navigating", async () => {
    mockConnectViaApi.mockResolvedValue(
      connectedOutcome({ coexistEligible: true, integrationId: "int-1" }),
    )
    mockSetCoexist.mockResolvedValue({ ok: true })
    renderPicker([selectableItem, disabledItem])

    await submitFirstRow({ coexist: true })

    expect(mockSetCoexist).toHaveBeenCalledTimes(1)
    expect(mockSetCoexist.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: "ws-1",
      channel,
      integrationId: "int-1",
      enabled: true,
      ...picker.coexistExtra,
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(mockPush).toHaveBeenCalledWith(picker.settingsPath)
  })

  test("a sessionError outcome renders the destructive alert with the try-again link and keeps the form rendered", async () => {
    mockConnectViaApi.mockResolvedValue({
      kind: "sessionError",
      code: "sessionExpired",
    })
    renderPicker([selectableItem, disabledItem])

    await submitFirstRow()

    expect(container.textContent).toContain(
      "channels.connectMany.sessionError.sessionExpired",
    )
    expect(linkByText(labels.tryAgain)?.getAttribute("href")).toBe(
      "/channels/create?workspaceId=ws-1",
    )
    // The form stays mounted: the operator can still retry the selection.
    expect(checkboxes().length).toBeGreaterThan(0)
    expect(mockPush).not.toHaveBeenCalled()
  })

  test("submitting 2+ selected items opens the batch dialog with exactly the selected items", async () => {
    const secondSelectable: ConnectPickerItem = {
      ...selectableItem,
      id: "item-selectable-2",
      name: "Selectable Item 2",
    }
    renderPicker([selectableItem, secondSelectable, disabledItem])

    const [, first, second] = checkboxes()
    await act(async () => {
      first?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      second?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await Promise.resolve()
    })
    await act(async () => {
      continueButton()?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockConnectViaApi).not.toHaveBeenCalled()
    const dialogProps = mockConnectManyDialog.mock.calls.at(-1)?.[0] as {
      items: ConnectPickerItem[]
    }
    expect(dialogProps.items.map((item) => item.id)).toEqual([
      "item-selectable",
      "item-selectable-2",
    ])
  })

  describe("leaving without connecting", () => {
    test("Cancel cancels the picker's own session, then goes back to the channel settings", () => {
      renderPicker([selectableItem])

      click(cancelButton())

      expect(mockCancelSession).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        id: "session-1",
      })
      expect(mockPush).toHaveBeenCalledWith(picker.settingsPath)
    })

    test("after a cancel, Cancel can be clicked again without a second cancel, and Continue stays off", () => {
      renderPicker([selectableItem])

      click(cancelButton())
      click(cancelButton())

      expect(mockCancelSession).toHaveBeenCalledTimes(1)
      expect(mockPush).toHaveBeenCalledTimes(2)
      expect(continueButton()?.hasAttribute("disabled")).toBe(true)
    })

    test("a failed cancel never blocks leaving", () => {
      mockCancelSession.mockRejectedValue(new Error("offline"))
      renderPicker([selectableItem])

      click(cancelButton())

      expect(mockPush).toHaveBeenCalledWith(picker.settingsPath)
    })

    const emptyLinks = (): string[] => ["actions.cancel", labels.tryAgain]

    test.each([
      0, 1,
    ])("the empty picker's link %i cancels the session once, and a second click still navigates", (index) => {
      renderPicker([])
      const text = emptyLinks()[index] ?? ""

      const first = click(linkByText(text))
      const second = click(linkByText(text))

      expect(mockCancelSession).toHaveBeenCalledTimes(1)
      expect(mockCancelSession).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        id: "session-1",
      })
      expect(first.defaultPrevented).toBe(false)
      expect(second.defaultPrevented).toBe(false)
    })

    test.each([
      0, 1,
    ])("a modified click on the empty picker's link %i opens a new tab and neither cancels nor locks this one", (index) => {
      renderPicker([])
      const text = emptyLinks()[index] ?? ""

      const ctrl = click(linkByText(text), { ctrlKey: true })
      const middle = click(linkByText(text), { button: 1 })
      expect(mockCancelSession).not.toHaveBeenCalled()
      expect(ctrl.defaultPrevented).toBe(false)
      expect(middle.defaultPrevented).toBe(false)

      click(linkByText(text))
      expect(mockCancelSession).toHaveBeenCalledTimes(1)
    })

    test("the empty picker's retry link preserves the workspace id", () => {
      renderPicker([])

      expect(linkByText(labels.tryAgain)?.getAttribute("href")).toBe(
        "/channels/create?workspaceId=ws-1",
      )
    })
  })

  describe("while a connect is pending", () => {
    test("Cancel and Add more are inert until the request settles, then work again", async () => {
      let settle: (value: unknown) => void = () => undefined
      mockConnectViaApi.mockReturnValue(
        new Promise((resolve) => {
          settle = resolve
        }),
      )
      renderPicker([selectableItem])
      await submitFirstRow()

      expect(cancelButton()?.hasAttribute("disabled")).toBe(true)
      expect(addMore()?.hasAttribute("disabled")).toBe(true)
      click(cancelButton())
      click(addMore())
      expect(mockCancelSession).not.toHaveBeenCalled()
      expect(mockPush).not.toHaveBeenCalled()
      expect(mockAssign).not.toHaveBeenCalled()

      // The connect failed: nothing was connected, so leaving works again.
      await act(async () => {
        settle(connectedOutcome({ status: "failed" }))
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(cancelButton()?.hasAttribute("disabled")).toBe(false)
      expect(addMore()?.hasAttribute("disabled")).toBe(false)
    })
  })

  describe("Add more button", () => {
    test.each([
      [
        "a mix of selectable and unavailable accounts",
        [selectableItem, disabledItem],
      ],
      ["only unavailable accounts", [disabledItem]],
      ["no accounts at all", []],
    ])("opens the forced-OAuth start in the same tab for %s, leaving the cancel to the start route", (_name, items) => {
      renderPicker(items)

      // No navigable URL that could cancel the session by itself.
      expect(
        Array.from(container.querySelectorAll("a")).some((link) =>
          link.getAttribute("href")?.includes("replacesSession"),
        ),
      ).toBe(false)
      click(addMore())

      expect(mockCancelSession).not.toHaveBeenCalled()
      expect(mockAssign).toHaveBeenCalledTimes(1)
      expect(mockAssign).toHaveBeenCalledWith(picker.addMoreHref)
    })

    test("locks Continue while the browser leaves for the start route", async () => {
      renderPicker([selectableItem])
      const [, firstRow] = checkboxes()
      await act(async () => {
        firstRow?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
        await Promise.resolve()
      })
      expect(continueButton()?.hasAttribute("disabled")).toBe(false)

      click(addMore())

      await vi.waitFor(() => {
        expect(continueButton()?.hasAttribute("disabled")).toBe(true)
        expect(addMore()?.hasAttribute("disabled")).toBe(true)
      })
      click(continueButton())
      click(addMore())
      expect(mockConnectViaApi).not.toHaveBeenCalled()
      expect(mockAssign).toHaveBeenCalledTimes(1)
    })
  })
})

describe("SelectFacebookAccounts on the direct Instagram login", () => {
  test("has no Add more button", () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    act(() => {
      root.render(
        <SelectFacebookAccounts
          items={[selectableItem]}
          provider="instagram"
          sessionId="session-1"
          workspaceId="ws-1"
        />,
      )
    })

    expect(
      Array.from(container.querySelectorAll("button")).some(
        (button) => button.textContent === "channels.connectMany.addMorePages",
      ),
    ).toBe(false)

    act(() => {
      root.unmount()
    })
    container.remove()
  })
})

describe("MessengerPages", () => {
  test("shows the unavailable reason on a disabled row", () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    act(() => {
      root.render(
        <MessengerPages
          canAddMorePages
          items={[
            selectableItem,
            {
              id: "item-unavailable",
              name: "Unavailable Item",
              secondary: "item-unavailable",
              disabled: true,
              disabledReason:
                "messenger.selectPage.unavailableInsufficientPermissions",
            },
          ]}
          sessionId="session-1"
          workspaceId="ws-1"
        />,
      )
    })

    expect(container.textContent).toContain(
      "messenger.selectPage.unavailableInsufficientPermissions",
    )

    act(() => {
      root.unmount()
    })
    container.remove()
  })
})
