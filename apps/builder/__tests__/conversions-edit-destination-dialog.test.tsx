// @vitest-environment jsdom

import {
  type ConversionSetupReasonCode,
  reasonClassification,
} from "@chatbotx.io/business/conversions/setup-vocabulary"
import { ORPCError } from "@orpc/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

/**
 * The editor moved here from the integration's Ads tab: this renders the real
 * chain (dialog, connected card, disconnect confirm, Test events card) and mocks
 * only the leaves: translations, routing, server actions and the data query.
 */

type ActionOptions = {
  onSuccess?: (result: { data?: unknown }) => void
  onError?: (result: { error: { serverError?: string } }) => void
}

const mocks = vi.hoisted(() => ({
  getDestination: vi.fn(),
  invalidate: vi.fn(),
  actions: [] as ActionOptions[],
  execute: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => "when", number: String }),
}))
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, options: ActionOptions) => {
    mocks.actions.push(options)
    return { execute: mocks.execute, isPending: false }
  },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useConversionDestination: () => mocks.getDestination(),
  useInvalidateConversions: () => mocks.invalidate,
}))
const action = vi.hoisted(() => ({ bind: () => "bound" }))
vi.mock("@/features/conversions/lib/capi-channel-actions", () => ({
  disconnectActions: { messenger: action, whatsapp: action },
}))
vi.mock(
  "@/features/meta-conversions/actions/save-capi-test-event-code.action",
  () => ({ saveCapiTestEventCodeAction: action }),
)
vi.mock(
  "@/features/meta-conversions/actions/send-capi-test-event.action",
  () => ({ sendCapiTestEventAction: action }),
)
vi.mock(
  "@/features/meta-conversions/components/capi-test-event-dialog",
  () => ({ CapiTestEventDialog: () => null }),
)
vi.mock("@/features/conversions/components/connection-settings", () => ({
  DatasetOverrides: () => <div>dataset-overrides-stub</div>,
  ConnectionFacts: ({
    destination,
  }: {
    destination: { details: { datasetId: string | null } | null }
  }) => <dl>{`facts:${destination.details?.datasetId ?? "—"}`}</dl>,
}))
vi.mock("@/features/conversions/components/destination-connect-button", () => ({
  DestinationConnectButton: ({
    isReconnect,
    disabled,
  }: {
    isReconnect: boolean
    disabled: boolean
  }) => (
    <button data-reconnect={isReconnect} disabled={disabled} type="button">
      connect-stub
    </button>
  ),
}))

const { EditDestinationDialog } = await import(
  "@/features/conversions/components/edit-destination-dialog"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const superAdmin = makeConversionsAccess({ isSuperAdmin: true })

const destination = (
  overrides: { reasonCode?: ConversionSetupReasonCode; code?: string } = {},
) => ({
  destinationKey: "meta:messenger:1",
  platform: "meta",
  channel: "messenger",
  integrationId: "1",
  name: "Shop",
  setup: {
    classification: overrides.reasonCode
      ? reasonClassification[overrides.reasonCode]
      : "ready",
    stage: null,
    steps: [
      {
        key: "connect",
        status: overrides.reasonCode ? "actionNeeded" : "done",
        required: true,
        reasonCode: overrides.reasonCode ?? null,
        fixAction: null,
      },
    ],
  },
  details: {
    datasetId: "ds-1",
    connectionMethod: "facebookLogin",
    settingsUpdatedAt: null,
    lastEditor: null,
    testModeOn: Boolean(overrides.code),
    testEventCode: overrides.code ?? null,
  },
})

describe("Edit destination dialog", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.actions = []
    mocks.getDestination.mockReturnValue({
      data: destination(),
      isError: false,
      error: null,
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (access = superAdmin, onClose = vi.fn()) => {
    act(() => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ConversionsAccessProvider access={access}>
            <EditDestinationDialog
              destinationKey="meta:messenger:1"
              onClose={onClose}
              whatsapp={{
                settings: null,
                oauthCallbackUrl: "",
                coexistIntegrationIds: [],
              }}
            />
          </ConversionsAccessProvider>
        </QueryClientProvider>,
      )
    })
    return onClose
  }
  const text = () => document.body.textContent ?? ""
  const button = (label: string) =>
    Array.from(document.body.querySelectorAll("button")).find((candidate) =>
      candidate.textContent?.includes(label),
    )

  test("Page-wide test mode shows 'Test mode on' in the warning colour, never Ready", () => {
    mocks.getDestination.mockReturnValue({
      data: destination({ reasonCode: "testModeOn", code: "TEST1" }),
      isError: false,
      error: null,
    })
    render()

    expect(text()).toContain("conversions.outcome.testModeOn")
    expect(text()).toContain("conversions.reasonHelp.testModeOn")
    expect(text()).not.toContain("conversions.status.ready")
    const badge = Array.from(document.body.querySelectorAll("span")).find(
      (candidate) =>
        candidate.textContent === "conversions.outcome.testModeOn" &&
        candidate.className.includes("amber"),
    )
    expect(badge).toBeDefined()
  })

  test("holds what the Ads tab held: status, dataset facts once, Disconnect, Events Manager links and Test events", () => {
    mocks.getDestination.mockReturnValue({
      data: destination({ code: "TEST1" }),
      isError: false,
      error: null,
    })
    render()

    expect(text()).toContain("conversions.destinations.actions.edit")
    expect(text()).toContain("conversions.status.ready")
    // The dataset is read once, in the connection facts.
    expect(text().match(/ds-1/g)).toHaveLength(1)
    expect(text()).toContain("facts:ds-1")
    expect(button("metaConversions.disconnect")).toBeDefined()
    expect(text()).toContain("metaConversions.openEventManager")
    expect(text()).toContain("metaConversions.help.delay")
    expect(text()).toContain("testEvents.title")
    expect(text()).toContain("testEvents.openTestEvents")
    // The stored code is shown, so test mode can be saved, cleared or sent from.
    expect(
      (document.body.querySelector("input") as HTMLInputElement).value,
    ).toBe("TEST1")
    expect((button("testEvents.send") as HTMLButtonElement).disabled).toBe(
      false,
    )
  })

  test("a super admin has every control enabled and no reason shown", () => {
    render()

    expect(
      (button("metaConversions.disconnect") as HTMLButtonElement).disabled,
    ).toBe(false)
    expect(
      (document.body.querySelector("input") as HTMLInputElement).disabled,
    ).toBe(false)
    expect(text()).not.toContain("conversions.disabled.")
  })

  test("another member sees the controls disabled with the reason", () => {
    render({ ...superAdmin, isSuperAdmin: false })

    expect(
      (button("metaConversions.disconnect") as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(
      (document.body.querySelector("input") as HTMLInputElement).disabled,
    ).toBe(true)
    expect((button("testEvents.save") as HTMLButtonElement).disabled).toBe(true)
    expect(text()).toContain("conversions.disabled.superAdminRequired")
  })

  test("on an expired trial Disconnect stays open and the rest is blocked", () => {
    render({ ...superAdmin, isExpired: true })

    expect(
      (button("metaConversions.disconnect") as HTMLButtonElement).disabled,
    ).toBe(false)
    expect(
      (document.body.querySelector("input") as HTMLInputElement).disabled,
    ).toBe(true)
    expect(text()).toContain("conversions.disabled.expired")
  })

  test("a destination that needs a reconnect offers Reconnect and says why", () => {
    mocks.getDestination.mockReturnValue({
      data: destination({ reasonCode: "reconnect" }),
      isError: false,
      error: null,
    })
    render()

    expect(text()).toContain("conversions.outcome.reconnect")
    expect(
      document.body.querySelector('[data-reconnect="true"]'),
    ).not.toBeNull()
  })

  test("a connected destination has no Reconnect button", () => {
    render()

    expect(document.body.querySelector("[data-reconnect]")).toBeNull()
  })

  test("a disconnect reloads Conversions and closes the dialog; the test code write reloads it too", () => {
    const onClose = render()
    // Order of useAction calls: save test code, send test event, then Disconnect (rendered last).
    const [save, send, disconnect] = mocks.actions

    act(() => save?.onSuccess?.({ data: { testEventCode: "T" } }))
    expect(mocks.invalidate).toHaveBeenCalledTimes(1)

    act(() => send?.onSuccess?.({ data: { success: true } }))
    expect(mocks.invalidate).toHaveBeenCalledTimes(2)
    act(() => send?.onError?.({ error: {} }))
    expect(mocks.invalidate).toHaveBeenCalledTimes(3)
    expect(onClose).not.toHaveBeenCalled()

    act(() => disconnect?.onSuccess?.({}))
    expect(mocks.invalidate).toHaveBeenCalledTimes(4)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test("a failed read shows Retry; an unknown destination renders nothing", () => {
    const refetch = vi.fn()
    mocks.getDestination.mockReturnValue({
      data: undefined,
      isError: true,
      error: new Error("boom"),
      refetch,
    })
    render()
    act(() => button("actions.retry")?.click())
    expect(refetch).toHaveBeenCalled()
    act(() => root.unmount())

    root = createRoot(container)
    mocks.getDestination.mockReturnValue({
      data: undefined,
      isError: true,
      error: new ORPCError("destinationNotFound", { status: 404 }),
    })
    act(() => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ConversionsAccessProvider access={superAdmin}>
            <EditDestinationDialog
              destinationKey="x"
              onClose={vi.fn()}
              whatsapp={{
                settings: null,
                oauthCallbackUrl: "",
                coexistIntegrationIds: [],
              }}
            />
          </ConversionsAccessProvider>
        </QueryClientProvider>,
      )
    })
    expect(text()).not.toContain("conversions.destinations.actions.edit")
  })

  test("a super admin can move events to another dataset or their own dataset and token; others cannot", () => {
    render()
    expect(text()).toContain("dataset-overrides-stub")

    act(() => root.unmount())
    root = createRoot(container)
    render(makeConversionsAccess({ isSuperAdmin: false }))
    expect(text()).not.toContain("dataset-overrides-stub")
  })

  test("Disconnect is the last control, after the test mode settings", () => {
    render()
    const labels = Array.from(document.body.querySelectorAll("button")).map(
      (candidate) => candidate.textContent ?? "",
    )
    const disconnectAt = labels.findIndex((label) =>
      label.includes("metaConversions.disconnect"),
    )
    expect(disconnectAt).toBeGreaterThan(
      labels.findIndex((label) => label.includes("testEvents.save")),
    )
  })
})
