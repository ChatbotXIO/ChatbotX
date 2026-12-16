// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

type ActionOptions = {
  onSuccess?: () => void
  onError?: (result: { error: { serverError?: string } }) => void
}

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  invalidate: vi.fn(),
  toastError: vi.fn(),
  options: {} as Record<string, ActionOptions>,
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}))
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidate }),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: { adsAPI: { key: () => ["adsAPI"] } },
}))
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (action: { kind: string }, options: ActionOptions) => {
    mocks.options[action.kind] = options
    return { executeAsync: vi.fn(), isPending: false }
  },
}))
vi.mock("@/features/ads-campaign/actions/connect.action", () => ({
  connectMessagingAdsAction: { bind: () => ({ kind: "connect" }) },
}))
vi.mock("@/features/ads-campaign/actions/disconnect.action", () => ({
  disconnectMessagingAdsAction: { bind: () => ({ kind: "disconnect" }) },
}))

const { useMessagingAdsConnection } = await import(
  "@/features/ads-campaign/hooks/use-messaging-ads-connection"
)

describe("useMessagingAdsConnection", () => {
  let container: HTMLDivElement
  let root: Root
  const onDisconnected = vi.fn()

  function Probe() {
    useMessagingAdsConnection({
      workspaceId: "ws1",
      channel: "messenger",
      integrationId: "3",
      onDisconnected,
    })
    return null
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.clearAllMocks()
    container = document.createElement("div")
    root = createRoot(container)
    act(() => root.render(<Probe />))
  })

  afterEach(() => {
    act(() => root.unmount())
  })

  test("a successful disconnect runs the caller's callback and refreshes the page data and the cached reports", () => {
    mocks.options.disconnect?.onSuccess?.()

    expect(onDisconnected).toHaveBeenCalledTimes(1)
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
    expect(mocks.invalidate).toHaveBeenCalledWith({ queryKey: ["adsAPI"] })
  })

  test.each([
    "connect",
    "disconnect",
  ])("a server error of %s is shown as a toast", (kind) => {
    mocks.options[kind]?.onError?.({ error: { serverError: "Meta said no" } })

    expect(mocks.toastError).toHaveBeenCalledWith("Meta said no")
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  test("an error without a server message shows no toast", () => {
    mocks.options.connect?.onError?.({ error: {} })

    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})
