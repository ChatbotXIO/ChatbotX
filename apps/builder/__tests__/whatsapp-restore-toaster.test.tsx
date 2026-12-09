// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { Toaster, toast } from "sonner"
import { afterEach, expect, test, vi } from "vitest"
import {
  type InitialWhatsappConnectResult,
  useWhatsappConnectForm,
} from "@/features/integration-whatsapp/hooks/use-whatsapp-connect-form"
import { useWhatsappSessionToast } from "@/features/integration-whatsapp/hooks/use-whatsapp-session-toast"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/features/inboxes/provider/inbox-hook", () => ({
  useInvalidateInboxes: () => vi.fn(),
}))
vi.mock("@/features/integration-whatsapp/actions/connect.action", () => ({
  connectWhatsappAction: vi.fn(),
}))

function ConnectRestore({
  initial,
}: {
  initial: InitialWhatsappConnectResult
}) {
  useWhatsappConnectForm({
    initialConnectResult: initial,
    onConnected: vi.fn(),
    stages: { start: vi.fn() } as never,
  })
  return null
}
function ReconnectRestore() {
  useWhatsappSessionToast(
    { status: "completed", result: { ok: true }, returnUrl: "/back" },
    {
      successMessage: "ads.connectAccounts.reconnectSuccess",
      onChanged: vi.fn(),
    },
  )
  return null
}

afterEach(() => {
  toast.dismiss()
})

test.each([
  [
    "duplicate",
    <ConnectRestore
      initial={{
        connectExisting: true,
        result: { type: "phoneNumbersAlreadyConnected" },
      }}
      key="connect"
    />,
    "channels.duplicated.whatsapp",
  ],
  [
    "failure",
    <ConnectRestore
      initial={{ connectExisting: false, result: null, error: "connectFailed" }}
      key="connect"
    />,
    "messages.connectFailed",
  ],
  [
    "failure's own message",
    <ConnectRestore
      initial={{
        connectExisting: false,
        result: null,
        error: "connectFailed",
        errorMessage: "Workspace limit reached",
      }}
      key="connect"
    />,
    "Workspace limit reached",
  ],
  [
    "start failure's reason",
    <ConnectRestore
      initial={{
        connectExisting: false,
        result: null,
        error: "connectFailed",
        errorKey: "channels.connectMany.sessionError.trialExpired",
      }}
      key="connect"
    />,
    "channels.connectMany.sessionError.trialExpired",
  ],
  [
    "connected",
    <ConnectRestore
      initial={{
        connectExisting: false,
        result: {
          type: "connected",
          workspaceId: "ws-1",
          isManual: false,
          redirectUrl: "/space/ws-1",
          outcome: {
            sourceId: "phone-1",
            name: "phone-1",
            status: "connected",
            integrationId: "1",
            coexistEligible: false,
          },
        },
      }}
      key="connect"
    />,
    "messages.connectSuccess",
  ],
  [
    "reconnect",
    <ReconnectRestore key="reconnect" />,
    "ads.connectAccounts.reconnectSuccess",
  ],
])("shows the %s restore toast when the toaster mounts afterward", async (_name, component, message) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  try {
    act(() => {
      root.render(
        <>
          {component}
          <Toaster />
        </>,
      )
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })
    expect(container.textContent).toContain(message)
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
