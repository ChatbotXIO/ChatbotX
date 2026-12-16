// @vitest-environment jsdom
import { connectErrorQueryCodes } from "@chatbotx.io/utils/connection"
import { act } from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  calls: [] as string[],
  pathname: "/space/ws-1/ads/click-to-message",
  search: "",
}))

vi.mock("next-intl", async () =>
  (await import("./helpers/google-ads-ui")).nextIntlMock(),
)
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: (url: string) => mocks.calls.push(`replace:${url}`),
  }),
  usePathname: () => mocks.pathname,
  useSearchParams: () => new URLSearchParams(mocks.search),
}))

import en from "../messages/en.json"
import { adsConnectErrorKey } from "../src/features/ads-connect/lib/connect-error-key"
import { click, type Mounted, mount } from "./helpers/google-ads-ui"

let ui: Mounted
beforeEach(() => {
  ui = mount()
  mocks.calls.length = 0
  mocks.search = ""
})
afterEach(() => ui.unmount())

const renderAlert = async (code?: string) => {
  mocks.search = `channel=messenger&integration=9${code ? `&connect_error=${code}` : ""}`
  const { AdsConnectErrorAlert } = await import(
    "@/features/ads-connect/components/ads-connect-error-alert"
  )
  ui.render(<AdsConnectErrorAlert />)
}

describe("AdsConnectErrorAlert", () => {
  test.each(
    connectErrorQueryCodes.options,
  )("%s maps to an existing translation key", (code) => {
    const key = adsConnectErrorKey[code].replace(
      "facebookAds.connectError.",
      "",
    )
    expect(Object.keys(en.facebookAds.connectError)).toContain(key)
  })

  test.each([
    ["provider_unavailable", "facebookAds.connectError.providerUnavailable"],
    ["permission_denied", "facebookAds.connectError.permissionDenied"],
    ["state_mismatch", "facebookAds.connectError.stateMismatch"],
    ["provider_denied", "facebookAds.connectError.providerDenied"],
    ["exchange_failed", "facebookAds.connectError.exchangeFailed"],
    ["internal_error", "facebookAds.connectError.generic"],
  ])("%s shows its own message in a role=alert", async (code, key) => {
    await renderAlert(code)

    const alert = ui.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(key)
    expect(alert?.textContent).toContain("facebookAds.connectError.title")
  })

  test.each([
    ["no connect error", undefined],
    ["an unknown code", "nonsense"],
  ])("%s shows nothing", async (_label, code) => {
    await renderAlert(code)

    expect(ui.container.querySelector('[role="alert"]')).toBeNull()
  })

  test("Dismiss hides the alert and drops only connect_error from the URL", async () => {
    await renderAlert("provider_unavailable")

    click(
      ui.container.querySelector(
        '[aria-label="facebookAds.connectError.dismiss"]',
      ),
    )
    act(() => undefined)

    expect(ui.container.querySelector('[role="alert"]')).toBeNull()
    expect(mocks.calls).toEqual([
      "replace:/space/ws-1/ads/click-to-message?channel=messenger&integration=9",
    ])
  })
})
