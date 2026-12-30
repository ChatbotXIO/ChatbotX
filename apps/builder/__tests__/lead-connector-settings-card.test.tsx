// @vitest-environment jsdom
import { act } from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const { copySpy } = vi.hoisted(() => ({ copySpy: vi.fn() }))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join(",")}` : key,
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}))
vi.mock("@/hooks/use-clipboard", () => ({
  useClipboard: () => ({ handleCopy: copySpy }),
}))
vi.mock(
  "@/features/platform-credentials/lead-connector/update-lead-connector-settings.action",
  () => ({ updateLeadConnectorSettingsAction: { bind: () => vi.fn() } }),
)
vi.mock(
  "@/features/platform-credentials/lead-connector/delete-lead-connector-settings.action",
  () => ({ deleteLeadConnectorSettingsAction: { bind: () => vi.fn() } }),
)

import { LeadConnectorSettings } from "@/features/platform-credentials/lead-connector/lead-connector-settings"
import {
  buttonByText,
  click,
  type Mounted,
  mount,
} from "./helpers/google-ads-ui"

const returnUrl = "https://broker.test/integrations/crm/callback"
const scopes = ["contacts.readonly", "contacts.write"]

let ui: Mounted
beforeEach(() => {
  vi.clearAllMocks()
  ui = mount()
})
afterEach(() => ui.unmount())

const copy = (name: string) => {
  const button = ui.container.querySelector<HTMLButtonElement>(
    `button[aria-label="actions.copyNamed:${name}"]`,
  )
  act(() => button?.click())
}

describe("LeadConnectorSettings", () => {
  test("inherited: says so and still shows what to register", () => {
    ui.render(
      <LeadConnectorSettings
        isInherited
        publicConfig={null}
        returnUrl={returnUrl}
        scopes={scopes}
      />,
    )

    expect(ui.container.textContent).toContain(
      "platformCredentials.usingPlatformDefault",
    )
    expect(ui.container.textContent).toContain(returnUrl)
    for (const scope of scopes) {
      expect(ui.container.textContent).toContain(scope)
    }
  })

  test("configured: shows the client id", () => {
    ui.render(
      <LeadConnectorSettings
        publicConfig={{ clientId: "app-1" }}
        returnUrl={returnUrl}
        scopes={scopes}
      />,
    )

    expect(ui.container.textContent).toContain("app-1")
    expect(ui.container.textContent).not.toContain("platformCredentials.")
  })

  test("copies the return address, and the scopes separated by spaces", () => {
    ui.render(
      <LeadConnectorSettings
        publicConfig={null}
        returnUrl={returnUrl}
        scopes={scopes}
      />,
    )

    copy("fields.authCallbackUrl.label")
    expect(copySpy).toHaveBeenLastCalledWith(returnUrl)

    copy("fields.tokenScopes.label")
    expect(copySpy).toHaveBeenLastCalledWith("contacts.readonly contacts.write")
  })
})

describe("LeadConnector app key dialog", () => {
  const field = (name: string) => {
    const input = document.querySelector<HTMLInputElement>(
      `input[name="${name}"]`,
    )
    if (!input) {
      throw new Error(`no ${name} field`)
    }
    return input
  }
  const type = async (name: string, value: string) => {
    const input = field(name)
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
      await Promise.resolve()
    })
  }
  const openDialog = (clientId: string | null) => {
    ui.render(
      <LeadConnectorSettings
        publicConfig={clientId === null ? null : { clientId }}
        returnUrl={returnUrl}
        scopes={scopes}
      />,
    )
    click(buttonByText(ui.container, "actions.edit"))
  }
  const save = () => buttonByText(document.body, "actions.save")
  const text = () => document.body.textContent
  const KEEP_HINT = "fields.clientSecret.keepHint"

  test("a blank secret keeps the stored one while the client id is the saved one", async () => {
    openDialog("app-1")
    await type("clientId", " app-1 ")

    expect(text()).toContain(KEEP_HINT)
    expect(text()).toContain("fields.clientSecret.isSet")
    await vi.waitFor(() => expect(save()?.disabled).toBe(false))
  })

  test("another client id needs its own secret", async () => {
    openDialog("app-1")
    await type("clientId", "app-2")

    expect(text()).not.toContain(KEEP_HINT)
    expect(text()).toContain("fields.clientSecret.isNotSet")
    expect(save()?.disabled).toBe(true)

    await type("clientSecret", "   ")
    expect(save()?.disabled).toBe(true)

    await type("clientSecret", "new-secret")
    await vi.waitFor(() => expect(save()?.disabled).toBe(false))
  })

  test("going back to the saved client id keeps the stored secret again", async () => {
    openDialog("app-1")
    await type("clientId", "app-2")
    await type("clientId", "app-1")

    expect(text()).toContain(KEEP_HINT)
    await vi.waitFor(() => expect(save()?.disabled).toBe(false))
  })

  test("nothing stored yet: a secret is needed", async () => {
    openDialog(null)
    await type("clientId", "app-1")

    expect(text()).not.toContain(KEEP_HINT)
    expect(save()?.disabled).toBe(true)
  })
})
