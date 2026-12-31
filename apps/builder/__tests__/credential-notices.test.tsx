// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { CredentialNotices } from "../src/features/platform-credentials/credential-notices"

describe("CredentialNotices", () => {
  let container: HTMLDivElement
  let root: Root

  const render = (
    notices: Parameters<typeof CredentialNotices>[0]["notices"],
  ) =>
    act(() =>
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <CredentialNotices notices={notices} />
        </NextIntlClientProvider>,
      ),
    )

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  test("renders nothing when no credential has a notice", () => {
    render([{ type: "zalo", notice: null }])

    expect(container.textContent).toBe("")
  })

  test("one notice is one line with the integration and the field names", () => {
    render([{ type: "zalo", notice: "reenterWebhookSecret" }])

    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1)
    expect(container.textContent).toBe(
      "Zalo: re-enter the OA Secret Key to verify webhooks.",
    )
  })
})
