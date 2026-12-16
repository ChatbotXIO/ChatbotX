// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

type ActionCallbacks = {
  onError?: (args: { error: { serverError?: string } }) => void
  onSuccess?: () => void
}

const h = vi.hoisted(() => ({
  callbacks: {} as ActionCallbacks,
  refresh: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: h.refresh }),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("sonner", () => ({ toast: { error: h.toastError, success: vi.fn() } }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, callbacks: ActionCallbacks) => {
    h.callbacks = callbacks
    return { execute: vi.fn(), isPending: false }
  },
}))
vi.mock(
  "../src/features/integration-seedance/actions/disconnect.action",
  () => ({ disconnectSeedanceAction: { bind: () => undefined } }),
)
vi.mock(
  "../src/features/integration-elevenlabs/actions/disconnect.action",
  () => ({ disconnectElevenLabsAction: { bind: () => undefined } }),
)

const { SeedanceDisconnectDialog } = await import(
  "../src/features/integration-seedance/seedance-disconnect-dialog"
)
const { ElevenLabsDisconnectDialog } = await import(
  "../src/features/integration-elevenlabs/elevenlabs-disconnect-dialog"
)

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe.each([
  ["Seedance", SeedanceDisconnectDialog],
  ["ElevenLabs", ElevenLabsDisconnectDialog],
])("%s disconnect", (_name, Dialog) => {
  test("a refused disconnect says why instead of failing silently", async () => {
    await act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <Dialog />
        </NextIntlClientProvider>,
      )
    })

    act(() => h.callbacks.onError?.({ error: { serverError: "Not allowed" } }))

    expect(h.toastError).toHaveBeenCalledWith("Not allowed")
    expect(h.refresh).not.toHaveBeenCalled()
  })
})
