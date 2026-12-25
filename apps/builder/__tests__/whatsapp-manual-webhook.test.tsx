// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../src/features/integration-whatsapp/queries", () => ({}))
vi.mock("@/features/tenant/tenant-settings-provider", () => ({
  useTenantSettings: () => ({ name: "Acme" }),
}))

const { WhatsappManualWebhook } = await import(
  "../src/features/integration-whatsapp/components/whatsapp-manual-webhook"
)

const inputValues = (el: HTMLElement) =>
  Array.from(el.querySelectorAll("input")).map((input) => input.value)

const render = (
  setup: Parameters<typeof WhatsappManualWebhook>[0]["setup"],
) => {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  act(() =>
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <WhatsappManualWebhook setup={setup} />
      </NextIntlClientProvider>,
    ),
  )
  return container
}

describe("WhatsappManualWebhook", () => {
  test("shows callback url, hidden verify token and fields for a manual number", () => {
    const el = render({
      id: "1",
      webhookUrl: "https://x.test/integrations/whatsapp/webhook/1",
      verifyToken: "secret-token-123",
      hasAppSecret: false,
    })
    expect(inputValues(el)).toContain(
      "https://x.test/integrations/whatsapp/webhook/1",
    )
    expect(el.textContent).toContain("calls")
    expect(el.textContent).toContain("so Acme doesn't verify")
    expect(inputValues(el)).not.toContain("secret-token-123")
    const reveal = el.querySelector<HTMLButtonElement>(
      'button[aria-label="Show Webhook verification token"]',
    )
    act(() => reveal?.click())
    expect(inputValues(el)).toContain("secret-token-123")
  })

  test("omits the unsigned notice when an app secret is stored", () => {
    const el = render({
      id: "1",
      webhookUrl: "https://x.test/w",
      verifyToken: "t",
      hasAppSecret: true,
    })
    expect(el.textContent).not.toContain("doesn't verify")
  })

  test("renders nothing for a number that is not manual", () => {
    expect(render(undefined).textContent).toBe("")
  })
})
