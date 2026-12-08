// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), error: vi.fn() }))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("sonner", () => ({ toast: { error: mocks.error } }))
vi.mock("@/features/integration-whatsapp/libs/navigate-connect", () => ({
  navigateWhatsappIntegration: mocks.navigate,
}))

import { WhatsappCapiConnectButton } from "@/features/integration-whatsapp/components/whatsapp-capi-connect-button"

test("navigates the same tab to start CAPI without opening a popup", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement("div")
  const root = createRoot(container)
  const open = vi.spyOn(window, "open")
  act(() =>
    root.render(
      <WhatsappCapiConnectButton
        integrationWhatsappId="42"
        settings={{ clientId: "client", capiConfigId: "capi" } as never}
        workspaceId="1"
      />,
    ),
  )
  act(() => container.querySelector("button")?.click())
  expect(mocks.navigate).toHaveBeenCalledWith("capi", "1", "42", undefined)
  expect(open).not.toHaveBeenCalled()
  act(() => root.unmount())
  open.mockRestore()
})

test.each([
  [null, "messages.needToAddSettings"],
  [{ clientId: "client" }, "metaConversions.errors.capiNotConfigured"],
])("explains missing CAPI settings", (settings, message) => {
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement("div")
  const root = createRoot(container)
  act(() =>
    root.render(
      <WhatsappCapiConnectButton
        integrationWhatsappId="42"
        settings={settings as never}
        workspaceId="1"
      />,
    ),
  )
  act(() => container.querySelector("button")?.click())
  expect(mocks.error).toHaveBeenCalledWith(message)
  expect(mocks.navigate).not.toHaveBeenCalled()
  act(() => root.unmount())
})

test("supports a custom label and disabled state", () => {
  const container = document.createElement("div")
  const root = createRoot(container)
  act(() =>
    root.render(
      <WhatsappCapiConnectButton
        disabled
        integrationWhatsappId="42"
        label="Retry"
        settings={null}
        workspaceId="1"
      />,
    ),
  )
  expect(container.querySelector("button")?.disabled).toBe(true)
  expect(container.textContent).toBe("Retry")
  act(() => root.unmount())
})
