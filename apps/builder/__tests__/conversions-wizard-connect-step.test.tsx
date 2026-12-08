// @vitest-environment jsdom

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock(
  "@/features/meta-conversions/components/capi-custom-connect-form",
  () => ({ CapiCustomConnectForm: () => <div data-testid="custom-form" /> }),
)
const connectButton = vi.hoisted(() => ({ props: vi.fn() }))
vi.mock("@/features/conversions/components/destination-connect-button", () => ({
  DestinationConnectButton: (props: unknown) => {
    connectButton.props(props)
    return <button type="button">connect</button>
  },
}))

const { ConnectStep } = await import(
  "@/features/conversions/components/wizard-connect-step"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const destination = (
  status: "done" | "actionNeeded",
  details: Partial<NonNullable<ConversionDestinationItem["details"]>> | null,
) =>
  ({
    destinationKey: "meta:messenger:1",
    platform: "meta",
    channel: "messenger",
    integrationId: "1",
    name: "Shop A",
    setup: {
      classification: "ready",
      stage: null,
      steps: [
        {
          key: "connect",
          status,
          required: true,
          reasonCode: status === "done" ? null : "notConnected",
          fixAction: null,
          detail: {},
        },
      ],
    },
    details,
  }) as unknown as ConversionDestinationItem

const onEditConnection = vi.fn()

describe("Wizard Connect step", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    onEditConnection.mockReset()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (
    item: ConversionDestinationItem,
    access = makeConversionsAccess({ isSuperAdmin: true }),
  ) => {
    act(() => {
      root.render(
        <ConversionsAccessProvider access={access}>
          <ConnectStep
            destination={item}
            onChanged={vi.fn()}
            onEditConnection={onEditConnection}
            whatsapp={{
              settings: null,
            }}
          />
        </ConversionsAccessProvider>,
      )
    })
  }

  test("a connected destination says how it sends and to which dataset; changes go through Edit connection, not repeated here", () => {
    render(
      destination("done", {
        connectionMethod: "facebookLogin",
        datasetId: "123456",
      }),
    )

    expect(container.textContent).toContain(
      "conversions.wizard.connect.connected",
    )
    expect(container.textContent).toContain(
      "conversions.drawer.technical.methodFacebookLogin · conversions.drawer.technical.dataset 123456",
    )
    // No dataset fields and no Disconnect of its own.
    expect(container.querySelector("input")).toBeNull()
    expect(container.textContent).not.toContain("metaConversions.disconnect")
    const edit = Array.from(container.querySelectorAll("button")).find(
      (button) =>
        button.textContent === "conversions.destinations.actions.edit",
    )
    act(() => edit?.click())
    expect(onEditConnection).toHaveBeenCalledWith("meta:messenger:1")
  })

  test("without the stored facts it only says it is connected", () => {
    render(destination("done", null), makeConversionsAccess())

    const title = Array.from(container.querySelectorAll("p")).find(
      (line) => line.textContent === "conversions.wizard.connect.connected",
    )
    expect(title?.parentElement?.textContent).toBe(
      "conversions.wizard.connect.connected",
    )
  })

  test("not connected: both ways to connect are shown side by side, nothing collapsed", () => {
    render(destination("actionNeeded", null))

    expect(container.textContent).toContain("metaConversions.connect.title")
    expect(container.textContent).toContain(
      "metaConversions.methods.custom.title",
    )
    expect(
      container.querySelector('[data-testid="custom-form"]'),
    ).not.toBeNull()
    expect(container.textContent).toContain("connect")
  })

  test("names this wizard step as the surface a same-tab connect returns to", () => {
    render(destination("actionNeeded", null))
    expect(connectButton.props).toHaveBeenLastCalledWith(
      expect.objectContaining({
        whatsappReturnParams: {
          destination: "meta:messenger:1",
          step: "connect",
        },
      }),
    )
  })

  test("not connected, without the admin right: the custom form is not offered", () => {
    render(destination("actionNeeded", null), makeConversionsAccess())

    expect(container.querySelector('[data-testid="custom-form"]')).toBeNull()
  })
})
