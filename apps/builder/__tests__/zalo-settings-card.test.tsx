// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock(
  "../src/features/platform-credentials/zalo/update-zalo-settings.action",
  () => ({ updateZaloSettingsAction: vi.fn() }),
)
vi.mock(
  "../src/features/platform-credentials/zalo/delete-zalo-settings.action",
  () => ({ deleteZaloSettingsAction: vi.fn() }),
)
vi.mock(
  "../src/features/platform-credentials/provider/credential-scope-context",
  () => ({ useCredentialScope: () => "platform" }),
)

const { EditZaloSettingsForm, ZaloSettings } = await import(
  "../src/features/platform-credentials/zalo/zalo-settings"
)

const text = messages.fields.oaSecretKey

describe("Zalo credential settings", () => {
  let container: HTMLDivElement
  let root: Root

  const render = (element: React.ReactNode) =>
    act(() =>
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          {element}
        </NextIntlClientProvider>,
      ),
    )

  const inputNamed = (name: string) =>
    container.querySelector<HTMLInputElement>(`input[name="${name}"]`)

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

  test.each([
    [false, false, text.missing],
    [true, false, text.pending],
    [true, true, text.verified],
  ])("hasVerifyToken=%s, isVerified=%s", (hasVerifyToken, isVerified, status) => {
    render(
      <ZaloSettings
        callbackOrigin="https://app.test"
        isVerified={isVerified}
        notice={null}
        publicConfig={{ clientId: "app-1", version: "v2.0", hasVerifyToken }}
        webhookUrl="https://app.test/integrations/zalo/webhook"
      />,
    )

    expect(container.textContent).toContain(status)
  })

  test("an old row shows the re-enter status, not the missing one", () => {
    render(
      <ZaloSettings
        callbackOrigin="https://app.test"
        isVerified={false}
        notice="reenterWebhookSecret"
        publicConfig={{
          clientId: "app-1",
          version: "v2.0",
          hasVerifyToken: false,
        }}
        webhookUrl="https://app.test/integrations/zalo/webhook"
      />,
    )

    expect(container.textContent).toContain(text.reenter)
    expect(container.textContent).not.toContain(text.missing)
  })

  test("only the App ID, App Secret and version are needed to save", () => {
    render(<EditZaloSettingsForm publicConfig={null} />)

    expect(container.textContent).toContain(text.hint)
    expect(container.querySelectorAll('input[type="password"]')).toHaveLength(2)
    expect(inputNamed("clientId")?.value).toBe("")
  })
})
