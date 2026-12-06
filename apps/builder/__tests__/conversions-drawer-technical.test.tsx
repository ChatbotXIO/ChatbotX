// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => "date" }),
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: vi.fn(), isPending: false }),
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/actions/destination", () => ({
  setConversionDestinationDatasetAction: { bind: () => vi.fn() },
}))
vi.mock("@/features/conversions/lib/capi-channel-actions", () => ({
  customConnectActions: { messenger: {}, instagram: {}, whatsapp: {} },
}))
vi.mock(
  "@/features/meta-conversions/components/capi-custom-connect-form",
  () => ({ CapiCustomConnectForm: () => null }),
)
vi.mock("@chatbotx.io/ui/components/ui/collapsible", () => ({
  Collapsible: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  CollapsibleTrigger: ({ children }: { children: React.ReactNode }) => (
    <button type="button">{children}</button>
  ),
  CollapsibleContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}))

const { TechnicalDetails } = await import(
  "@/features/conversions/components/drawer-technical"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const destination = {
  destinationKey: "meta:messenger:11",
  channel: "messenger",
  integrationId: "7",
  details: null,
  setup: null,
} as unknown as Parameters<typeof TechnicalDetails>[0]["destination"]

describe("TechnicalDetails test mode", () => {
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
  })

  const meta = (connectStatus: "done" | "actionNeeded") =>
    ({
      ...destination,
      setup: {
        classification: connectStatus === "done" ? "ready" : "notConnected",
        stage: null,
        steps: [
          {
            key: "connect",
            status: connectStatus,
            required: true,
            reasonCode: null,
            fixAction: null,
          },
        ],
      },
    }) as unknown as Parameters<typeof TechnicalDetails>[0]["destination"]

  const renderDetails = (
    target: Parameters<typeof TechnicalDetails>[0]["destination"],
  ) => {
    act(() => {
      root.render(
        <ConversionsAccessProvider
          access={makeConversionsAccess({ isSuperAdmin: true })}
        >
          <TechnicalDetails destination={target} onChanged={vi.fn()} />
        </ConversionsAccessProvider>,
      )
    })
  }

  test("a connected destination shows the test-mode hint as text only, with no Edit button of its own", () => {
    renderDetails(meta("done"))

    expect(container.textContent).toContain(
      "conversions.drawer.technical.testModeHint",
    )
    expect(container.querySelector('input[placeholder="TEST12345"]')).toBeNull()
    expect(
      Array.from(container.querySelectorAll("button")).some((button) =>
        button.textContent?.includes("conversions.destinations.actions.edit"),
      ),
    ).toBe(false)
  })

  test("a not-connected destination shows no test-mode hint", () => {
    renderDetails(meta("actionNeeded"))

    expect(container.textContent).not.toContain(
      "conversions.drawer.technical.testModeHint",
    )
  })

  test("a not-connected destination shows none of the connected-only actions", () => {
    renderDetails(meta("actionNeeded"))

    expect(container.textContent).not.toContain(
      "conversions.drawer.technical.customTitle",
    )
  })
})
