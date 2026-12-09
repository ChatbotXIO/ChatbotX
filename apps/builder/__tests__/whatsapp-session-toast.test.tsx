// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"
import type { WhatsappSessionResult } from "@/features/integration-whatsapp/libs/session-result"

const m = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  changed: vi.fn(),
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: m.replace, refresh: m.refresh }),
}))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("sonner", () => ({ toast: { success: m.success, error: m.error } }))

const { useWhatsappSessionToast } = await import(
  "@/features/integration-whatsapp/hooks/use-whatsapp-session-toast"
)

type Result = { ok: true }

function Restore({ restored }: { restored: WhatsappSessionResult<Result> }) {
  useWhatsappSessionToast(restored, {
    successMessage: "done",
    onChanged: m.changed,
  })
  return null
}

test.each([
  { status: "completed", result: { ok: true }, toast: ["success", "done"] },
  {
    status: "failed",
    result: null,
    errorMessage: "phone mismatch",
    toast: ["error", "phone mismatch"],
  },
  {
    status: "failed",
    result: null,
    toast: ["error", "messages.connectFailed"],
  },
  {
    status: "failed",
    result: null,
    startErrorKey: "channels.start",
    toast: ["error", "channels.start"],
  },
  { status: "cancelled", result: null, toast: null },
] as const)("restores a $status session once and removes the session parameter", async ({
  toast,
  ...session
}) => {
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  window.history.replaceState(
    {},
    "",
    "/settings?connectSession=123&connectError=x&other=1",
  )
  const root = createRoot(document.createElement("div"))
  const restored = { ...session, returnUrl: "/settings" }
  act(() => root.render(<Restore restored={restored} />))
  act(() => root.render(<Restore restored={{ ...restored }} />))
  await new Promise((resolve) => setTimeout(resolve, 0))

  expect(m.replace).toHaveBeenCalledOnce()
  expect(m.replace).toHaveBeenCalledWith("/settings?other=1")
  if (session.status === "cancelled") {
    expect(m.changed).not.toHaveBeenCalled()
  } else {
    expect(m.changed).toHaveBeenCalledOnce()
  }
  expect(m.refresh).toHaveBeenCalledTimes(
    session.status === "completed" ? 1 : 0,
  )
  if (toast) {
    expect(m[toast[0]]).toHaveBeenCalledExactlyOnceWith(toast[1])
  } else {
    expect(m.success).not.toHaveBeenCalled()
    expect(m.error).not.toHaveBeenCalled()
  }
  act(() => root.unmount())
})
