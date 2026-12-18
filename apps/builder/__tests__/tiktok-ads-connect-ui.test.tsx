// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  options: undefined as
    | {
        onSuccess?: (args: { data?: unknown }) => void
        onError?: (args: { error: { serverError?: string } }) => void
      }
    | undefined,
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
}))

vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, options: typeof mocks.options) => {
    mocks.options = options
    return { execute: vi.fn(), isPending: false }
  },
}))
vi.mock("sonner", () => ({ toast: mocks.toast }))
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock("@/hooks/use-clipboard", () => ({
  useClipboard: () => ({ handleCopy: vi.fn() }),
}))
vi.mock("@/features/integration-tiktok-ads/actions/connect.action", () => ({
  connectTiktokAds: { bind: () => "connect" },
}))
vi.mock(
  "@/features/platform-credentials/tiktok-ads/update-tiktok-ads-settings.action",
  () => ({ updateTiktokAdsSettingsAction: { bind: () => "update" } }),
)
vi.mock(
  "@/features/platform-credentials/tiktok-ads/delete-tiktok-ads-settings.action",
  () => ({ deleteTiktokAdsSettingsAction: { bind: () => "delete" } }),
)

const { useConnectTiktokAds } = await import(
  "../src/features/integration-tiktok-ads/hooks/use-connect-tiktok-ads"
)
const { TiktokAdsSettings } = await import(
  "../src/features/platform-credentials/tiktok-ads/tiktok-ads-settings"
)

describe("TikTok Ads UI", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.clearAllMocks()
    mocks.options = undefined
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const Probe = () => {
    useConnectTiktokAds("ws-1")
    return null
  }

  test("the not-yet-available answer is a neutral info toast, not an error", () => {
    act(() => root.render(<Probe />))

    mocks.options?.onSuccess?.({
      data: { notYetAvailableMessage: "Not supported yet" },
    })

    expect(mocks.toast.info).toHaveBeenCalledWith("Not supported yet")
    expect(mocks.toast.error).not.toHaveBeenCalled()
  })

  test("a real error stays an error toast", () => {
    act(() => root.render(<Probe />))

    mocks.options?.onError?.({ error: { serverError: "boom" } })

    expect(mocks.toast.error).toHaveBeenCalledWith("boom")
  })

  test("the credential card shows the redirect URL with a copy button before anything is configured", () => {
    act(() =>
      root.render(
        <TiktokAdsSettings
          callbackOrigin="https://app.example.com"
          publicConfig={null}
        />,
      ),
    )

    expect(container.textContent).toContain(
      "https://app.example.com/integrations/tiktok-ads/callback",
    )
    expect(container.textContent).toContain("platformCredentials.notConfigured")
    expect(container.textContent).not.toContain("fields.tiktokAds.appId")
  })

  test("a configured card shows the app id, the authorization URL and the redirect URL", () => {
    act(() =>
      root.render(
        <TiktokAdsSettings
          callbackOrigin="https://app.example.com"
          publicConfig={{
            appId: "app-1",
            authorizationUrl: "https://business-api.tiktok.com/portal/auth",
          }}
        />,
      ),
    )

    for (const text of [
      "app-1",
      "https://business-api.tiktok.com/portal/auth",
      "https://app.example.com/integrations/tiktok-ads/callback",
    ]) {
      expect(container.textContent).toContain(text)
    }
  })
})
