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

import { WhatsappReconnectButton } from "@/features/integration-whatsapp/components/whatsapp-reconnect-button"

function clickWith(settings: { clientId: string } | null) {
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement("div")
  const root = createRoot(container)
  act(() =>
    root.render(
      <WhatsappReconnectButton
        integrationWhatsappId="wa-1"
        settings={settings as never}
        workspaceId="ws-1"
      />,
    ),
  )
  act(() => container.querySelector("button")?.click())
  act(() => root.unmount())
}

test("navigates the same tab to start reconnect without opening a popup", () => {
  const open = vi.spyOn(window, "open")
  clickWith({ clientId: "app-1" })
  expect(mocks.navigate).toHaveBeenCalledWith("reconnect", "ws-1", "wa-1")
  expect(open).not.toHaveBeenCalled()
  open.mockRestore()
})

test("explains missing WhatsApp settings", () => {
  clickWith(null)
  expect(mocks.error).toHaveBeenCalledWith("messages.needToAddSettings")
  expect(mocks.navigate).not.toHaveBeenCalled()
})

test("stays disabled after the first click so a second session cannot start", () => {
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement("div")
  const root = createRoot(container)
  act(() =>
    root.render(
      <WhatsappReconnectButton
        integrationWhatsappId="wa-1"
        settings={{ clientId: "app-1" } as never}
        workspaceId="ws-1"
      />,
    ),
  )
  const button = () => container.querySelector("button") as HTMLButtonElement
  // Both in one tick: the second lands before the disabled state renders.
  act(() => {
    button().click()
    button().click()
  })
  expect(mocks.navigate).toHaveBeenCalledTimes(1)
  expect(button().disabled).toBe(true)
  act(() => root.unmount())
})
