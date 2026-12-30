// @vitest-environment jsdom
import { createTranslator } from "next-intl"
import { act } from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  query: "",
  replace: vi.fn(),
  refresh: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  executors: {} as Record<string, ReturnType<typeof vi.fn>>,
  options: {} as Record<
    string,
    {
      onSuccess?: (result: { data?: unknown }) => void
      onError?: (result: { error: { serverError?: string } }) => void
    }
  >,
}))

vi.mock("next-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-intl")>()
  const en = (await import("../messages/en.json")).default
  const translate = actual.createTranslator({ locale: "en", messages: en })
  return { ...actual, useTranslations: () => translate }
})
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace, refresh: mocks.refresh }),
  usePathname: () => "/space/1/settings/integrations/crm",
  useSearchParams: () => new URLSearchParams(mocks.query),
}))
vi.mock("sonner", () => ({ toast: mocks.toast }))
vi.mock("@/features/integration-lead-connector/actions/connect.action", () => ({
  connectLeadConnectorAction: { bind: () => "connect" },
}))
vi.mock(
  "@/features/integration-lead-connector/actions/reconnect.action",
  () => ({ reconnectLeadConnectorAction: { bind: () => "reconnect" } }),
)
vi.mock(
  "@/features/integration-lead-connector/actions/disconnect.action",
  () => ({ disconnectLeadConnectorAction: { bind: () => "disconnect" } }),
)
vi.mock("next-safe-action/hooks", () => ({
  useAction: (id: string, options: (typeof mocks.options)[string]) => {
    mocks.executors[id] ??= vi.fn()
    mocks.options[id] = options ?? {}
    return { execute: mocks.executors[id], isPending: false }
  },
}))

import { LeadConnectorManage } from "@/features/integration-lead-connector/lead-connector-manage"
import { messagesByLocale } from "@/i18n/messages"
import {
  buttonByText,
  click,
  type Mounted,
  mount,
} from "./helpers/google-ads-ui"

const NAME = "Acme CRM"
const PRODUCT_NAME = /HighLevel/i
const RAW_ARGUMENT_OR_PRODUCT_NAME = /[{}]|HighLevel/i
type Props = Parameters<typeof LeadConnectorManage>[0]
type Status = "connected" | "degraded" | "needs_reauth" | "paused"

let ui: Mounted
beforeEach(() => {
  vi.clearAllMocks()
  mocks.executors = {}
  mocks.options = {}
  mocks.query = ""
  ui = mount()
})
afterEach(() => ui.unmount())

const element = (status: Status | null, props: Partial<Props> = {}) => (
  <LeadConnectorManage
    connection={status ? { status, accountName: "Main account" } : null}
    isConfigured
    name={NAME}
    workspaceId="1"
    {...props}
  />
)
const render = (status: Status | null, props: Partial<Props> = {}) =>
  ui.render(element(status, props))

const text = () => document.body.textContent ?? ""
const button = (label: string) => buttonByText(document.body, label)

describe("LeadConnectorManage row", () => {
  test("not connected: the custom name and Connect only", () => {
    render(null)

    expect(text()).toContain(NAME)
    click(button("Connect"))
    expect(mocks.executors.connect).toHaveBeenCalled()
    expect(button("Disconnect")).toBeUndefined()
    expect(button("Reconnect")).toBeUndefined()
  })

  test.each([
    "connected",
    "degraded",
  ] as const)("%s: the account name with Disconnect", (status) => {
    render(status)

    expect(text()).toContain("Connected: Main account")
    expect(button("Disconnect")).toBeDefined()
    expect(button("Reconnect")).toBeUndefined()
    expect(button("Connect")).toBeUndefined()
  })

  test("needs reconnecting: both buttons and what to do if the account cannot be chosen", () => {
    render("needs_reauth")

    expect(text()).toContain("Main account · Needs reconnecting")
    expect(text()).toContain("remove the app from it")
    click(button("Reconnect"))
    expect(mocks.executors.reconnect).toHaveBeenCalled()
    expect(button("Disconnect")).toBeDefined()
  })

  test("paused: says so, with Disconnect only", () => {
    render("paused")

    expect(text()).toContain("Paused: Main account")
    expect(button("Disconnect")).toBeDefined()
    expect(button("Reconnect")).toBeUndefined()
  })

  test("without app keys, Reconnect is off and Disconnect still works", () => {
    render("needs_reauth", { isConfigured: false })

    expect(button("Reconnect")?.disabled).toBe(true)
    expect(button("Disconnect")?.disabled).toBe(false)
  })

  test("disconnect asks first and says the app is removed from the account", () => {
    render("connected")
    click(button("Disconnect"))

    expect(text()).toContain(`Disconnect ${NAME}`)
    expect(text()).toContain("removes the app from that account")
    expect(mocks.executors.disconnect).not.toHaveBeenCalled()
  })

  test("says only that it disconnected when nothing is in doubt", () => {
    render("connected")

    act(() =>
      mocks.options.disconnect.onSuccess?.({
        data: { removalUnconfirmed: false },
      }),
    )

    expect(mocks.toast.success).toHaveBeenCalledWith(
      `${NAME} disconnected successfully`,
    )
    expect(mocks.toast.warning).not.toHaveBeenCalled()
    expect(mocks.refresh).toHaveBeenCalled()
  })

  test("says the removal could not be confirmed when it could not", () => {
    render("connected")

    act(() =>
      mocks.options.disconnect.onSuccess?.({
        data: { removalUnconfirmed: true },
      }),
    )

    expect(mocks.toast.warning).toHaveBeenCalledWith(
      expect.stringContaining("couldn't confirm the app was removed"),
      expect.anything(),
    )
    expect(mocks.toast.success).not.toHaveBeenCalled()
    expect(mocks.refresh).toHaveBeenCalled()
  })
})

describe("LeadConnectorManage after an action", () => {
  test("a successful disconnect takes the old sign-in error away", () => {
    mocks.query = "connect_error=already_connected"
    render("connected")
    expect(text()).toContain("This workspace already has")

    act(() =>
      mocks.options.disconnect.onSuccess?.({
        data: { removalUnconfirmed: false },
      }),
    )

    expect(text()).not.toContain("This workspace already has")
    expect(document.body.querySelector('[role="alert"]')).toBeNull()
  })

  test.each([
    "disconnect",
    "reconnect",
  ])("a refused %s shows why and reads the row again", (action) => {
    render("needs_reauth")

    act(() =>
      mocks.options[action].onError?.({
        error: { serverError: "no longer connected" },
      }),
    )

    expect(mocks.toast.error).toHaveBeenCalledWith("no longer connected")
    expect(mocks.refresh).toHaveBeenCalled()
  })
})

const MESSAGES: [code: string, message: string][] = [
  ["account_in_use", "already connected to another workspace"],
  ["already_connected", "This workspace already has"],
  ["account_mismatch", "choose the same account as before"],
  ["multiple_accounts", "More than one account was approved"],
  ["no_account", "No account was approved"],
  ["scope_missing", "Not all permissions were approved"],
  ["exchange_failed", "didn't accept the sign-in"],
  ["provider_denied", "The sign-in was cancelled"],
  ["provider_error", "reported a problem during sign-in"],
  ["provider_unavailable", "didn't respond"],
  ["expired", "The sign-in took too long"],
  ["internal_error", "Something went wrong"],
]

describe("LeadConnectorManage connect errors", () => {
  test.each(MESSAGES)("%s has its own message", (code, message) => {
    mocks.query = `connect_error=${code}`
    render(null)

    expect(text()).toContain(message)
    expect(text()).toContain(NAME)
    expect(text()).not.toContain(code)
    expect(text()).not.toMatch(PRODUCT_NAME)
  })

  test("an unknown code gets the general message and is never echoed", () => {
    mocks.query = "connect_error=<b>zzz_secret</b>"
    render(null)

    expect(text()).toContain("Something went wrong")
    expect(text()).not.toContain("zzz_secret")
  })

  test("is shown once: the parameter leaves the URL at once, keeping the rest", () => {
    mocks.query = "tab=apps&connect_error=expired"
    render(null)

    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith(
      "/space/1/settings/integrations/crm?tab=apps",
      { scroll: false },
    )
    mocks.query = "tab=apps"
    render(null)
    expect(text()).toContain("The sign-in took too long")
  })

  test("does not come back after a reload of the cleaned URL", () => {
    mocks.query = ""
    render(null)

    expect(text()).not.toContain("Couldn't connect")
    expect(mocks.replace).not.toHaveBeenCalled()
  })

  test("can be dismissed, and goes when Connect is pressed again", () => {
    mocks.query = "connect_error=expired"
    render(null)

    click(button("Connect"))

    expect(text()).not.toContain("The sign-in took too long")
  })

  test("a markup-like custom name is shown as text", () => {
    mocks.query = "connect_error=expired"
    render(null, { name: "<img src=x>{n}'" })

    expect(document.body.querySelector("img")).toBeNull()
    expect(text()).toContain("<img src=x>{n}'")
  })
})

describe("LeadConnector messages", () => {
  test.each(
    Object.keys(messagesByLocale),
  )("every %s message formats with a name and an account", (locale) => {
    const catalog = messagesByLocale[locale as "en"] as {
      leadConnector: Record<string, unknown>
    }
    const errors: string[] = []
    const t = createTranslator({
      locale,
      messages: catalog as never,
      onError: (error) => errors.push(error.message),
    }) as unknown as (key: string, values: Record<string, string>) => string
    const keysOf = (messages: object): string[] =>
      Object.entries(messages).flatMap(([key, value]) =>
        typeof value === "string"
          ? [key]
          : keysOf(value).map((child) => `${key}.${child}`),
      )
    const keys = keysOf(catalog.leadConnector ?? {})

    expect(keys.length).toBeGreaterThan(15)
    for (const key of keys) {
      const message = t(`leadConnector.${key}`, {
        name: "NAME_ARG",
        account: "ACCOUNT_ARG",
        action: "ACTION_ARG",
        example: "EXAMPLE_ARG",
        message: "MESSAGE_ARG",
        min: "MIN_ARG",
        max: "MAX_ARG",
        fields: "FIELDS_ARG",
        allowed: "ALLOWED_ARG",
        status: "STATUS_ARG",
      })
      expect(message).not.toMatch(RAW_ARGUMENT_OR_PRODUCT_NAME)
    }
    for (const key of ["connected", "paused", "needsReconnect"]) {
      expect(t(`leadConnector.${key}`, { account: "ACCOUNT_ARG" })).toContain(
        "ACCOUNT_ARG",
      )
    }
    expect(
      t("leadConnector.disconnectConfirmation", { name: "NAME_ARG" }),
    ).toContain("NAME_ARG")
    expect(errors).toEqual([])
  })
})
