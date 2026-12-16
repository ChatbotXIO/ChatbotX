// @vitest-environment jsdom

import type { ClickToMessageConnection } from "@chatbotx.io/business/ads-analytics/reporting-schema"
import { act, type ReactNode, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  connection: vi.fn(),
  params: { value: {} as Record<string, string | null> },
}))

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}|${Object.values(values).join("|")}` : key,
}))
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    className,
    "aria-label": ariaLabel,
  }: {
    children: ReactNode
    href: string
    className?: string
    "aria-label"?: string
  }) => (
    <a aria-label={ariaLabel} className={className} href={href}>
      {children}
    </a>
  ),
}))
// Same shape as nuqs: the URL value of one key, with a setter.
vi.mock("nuqs", async () => {
  const actual = await vi.importActual<typeof import("nuqs")>("nuqs")
  return {
    ...actual,
    useQueryState: (key: string) => {
      const [value, setValue] = useState<string | null>(
        mocks.params.value[key] ?? null,
      )
      return [key === "q" ? (value ?? "") : value, setValue]
    },
  }
})
vi.mock("@/features/inboxes/hooks/use-inbox-avatars", () => ({
  useInboxAvatars: () => new Map(),
}))
vi.mock("@/features/inboxes/components/inbox-page-avatar", () => ({
  InboxPageAvatar: () => <span data-avatar />,
}))
vi.mock("@/features/ads-campaign/hooks/use-messaging-ads-connection", () => ({
  useMessagingAdsConnection: (input: {
    integrationId: string
    onDisconnected?: () => void
  }) => {
    mocks.connection(input.integrationId)
    return {
      connect: () => mocks.connect(input.integrationId),
      isConnecting: false,
      disconnect: () => {
        mocks.disconnect(input.integrationId)
        input.onDisconnected?.()
      },
      isDisconnecting: false,
    }
  },
}))

const { MessagingAdsList } = await import(
  "@/features/ads-campaign/components/messaging-ads-list"
)

const row = (
  channel: ClickToMessageConnection["channel"],
  integrationId: string,
  label: string,
  status: ClickToMessageConnection["status"],
): ClickToMessageConnection => ({
  kind: "clickToMessage",
  network: "meta",
  channel,
  integrationId,
  inboxId: `inbox-${integrationId}`,
  label,
  status,
})
const ROWS = [
  row("whatsapp", "1", "Shop number", "connected"),
  row("whatsapp", "2", "Support number", "notConnected"),
  row("messenger", "3", "Shop page", "reconnectRequired"),
  row("instagram", "4", "Shop IG", "connected"),
  row("instagram", "5", "Login IG", "unsupported"),
]

describe("MessagingAdsList", () => {
  let container: HTMLDivElement
  let root: Root

  const render = (isSuperAdmin = true, rows = ROWS) =>
    act(() => {
      root.render(
        <MessagingAdsList
          isSuperAdmin={isSuperAdmin}
          rows={rows}
          workspaceId="ws1"
        />,
      )
    })
  const rowOf = (name: string) =>
    Array.from(container.querySelectorAll("tbody tr")).find((tr) =>
      tr.textContent?.includes(name),
    ) as HTMLTableRowElement
  const names = () =>
    Array.from(container.querySelectorAll("tbody tr")).map(
      (tr) => tr.querySelector("td > *")?.textContent,
    )
  const control = (scope: ParentNode, label: string) =>
    Array.from(scope.querySelectorAll("button, a")).find(
      (element) => element.textContent?.trim() === label,
    ) as HTMLElement | undefined
  const click = (element: Element | undefined | null) =>
    act(() => (element as HTMLElement | undefined)?.click())

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    mocks.connect.mockReset()
    mocks.disconnect.mockReset()
    mocks.params.value = {}
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("lists every account of every channel with its status", () => {
    render()

    expect(names()).toEqual([
      "Shop numberfields.whatsapp.label",
      "Support numberfields.whatsapp.label",
      "Shop pagefields.messenger.label",
      "Shop IGfields.instagram.label",
      "Login IGfields.instagram.label",
    ])
    expect(rowOf("Shop number").textContent).toContain(
      "ads.connections.status.connected",
    )
    expect(rowOf("Support number").textContent).toContain(
      "ads.connections.status.notConnected",
    )
    expect(rowOf("Shop page").textContent).toContain(
      "ads.connections.status.reconnectRequired",
    )
  })

  test("a row offers the action its status needs", () => {
    render()

    expect(control(rowOf("Support number"), "actions.connect")).toBeDefined()
    expect(
      control(rowOf("Shop page"), "ads.overview.actions.reconnect"),
    ).toBeDefined()
    expect(control(rowOf("Shop page"), "actions.disconnect")).toBeDefined()
    expect(
      control(rowOf("Support number"), "actions.disconnect"),
    ).toBeUndefined()
    const connected = rowOf("Shop number")
    expect(control(connected, "clickToMessageAds.list.manageAds")).toBeDefined()
    expect(control(connected, "actions.disconnect")).toBeDefined()
    expect(control(connected, "actions.connect")).toBeUndefined()
  })

  test("the name opens the account's detail", () => {
    render()

    expect(rowOf("Shop page").querySelector("a")?.getAttribute("href")).toBe(
      "/space/ws1/ads/click-to-message?channel=messenger&integration=3",
    )
    expect(
      control(
        rowOf("Shop number"),
        "clickToMessageAds.list.manageAds",
      )?.getAttribute("href"),
    ).toBe("/space/ws1/ads/click-to-message?channel=whatsapp&integration=1")
  })

  test("Connect and Reconnect start the connect of that row's integration", () => {
    render()

    click(control(rowOf("Support number"), "actions.connect"))
    click(control(rowOf("Shop page"), "ads.overview.actions.reconnect"))

    expect(mocks.connect.mock.calls).toEqual([["2"], ["3"]])
  })

  test("Disconnect asks first and only the confirm button disconnects", () => {
    render()

    click(control(rowOf("Shop number"), "actions.disconnect"))
    const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog.textContent).toContain(
      "ads.connections.disconnect.description",
    )
    expect(mocks.disconnect).not.toHaveBeenCalled()

    click(control(document.body, "actions.cancel"))
    expect(mocks.disconnect).not.toHaveBeenCalled()

    click(control(rowOf("Shop number"), "actions.disconnect"))
    click(
      control(
        document.body.querySelector('[role="dialog"]') as HTMLElement,
        "actions.disconnect",
      ),
    )
    expect(mocks.disconnect.mock.calls).toEqual([["1"]])
  })

  test("an Instagram account on native login is a row with the short explanation and no connect button; only a super admin gets the Facebook link", () => {
    render(true)
    const unsupported = rowOf("Login IG")
    expect(unsupported.textContent).toContain(
      "clickToMessageAds.list.unsupported",
    )
    expect(control(unsupported, "actions.connect")).toBeUndefined()
    expect(unsupported.querySelector("a")?.getAttribute("href")).toBe(
      "/channels/create?channel=instagram-facebook&workspaceId=ws1",
    )

    render(false)
    expect(rowOf("Login IG").querySelector("a")).toBeNull()
    expect(mocks.connection).not.toHaveBeenCalledWith("5")
  })

  test("every row action is named after its account, with its visible label inside", () => {
    render()
    const nameOf = (account: string, label: string) =>
      control(rowOf(account), label)?.getAttribute("aria-label")

    expect(nameOf("Support number", "actions.connect")).toBe(
      "ads.connections.joinedLabel|actions.connect|Support number",
    )
    expect(nameOf("Shop page", "ads.overview.actions.reconnect")).toBe(
      "ads.connections.joinedLabel|ads.overview.actions.reconnect|Shop page",
    )
    expect(nameOf("Shop number", "clickToMessageAds.list.manageAds")).toBe(
      "ads.connections.joinedLabel|clickToMessageAds.list.manageAds|Shop number",
    )
    expect(nameOf("Shop number", "actions.disconnect")).toBe(
      "ads.connections.joinedLabel|actions.disconnect|Shop number",
    )
    expect(nameOf("Login IG", "metaConversions.connectViaFacebook")).toBe(
      "ads.connections.joinedLabel|metaConversions.connectViaFacebook|Login IG",
    )
  })

  test("chips count per channel and filter the rows", () => {
    render()
    const chip = (label: string) =>
      Array.from(container.querySelectorAll("button")).find((button) =>
        button.textContent?.startsWith(label),
      ) as HTMLElement

    expect(chip("clickToMessageAds.list.all").textContent).toContain("5")
    expect(chip("fields.whatsapp.label").textContent).toContain("2")
    expect(chip("fields.instagram.label").textContent).toContain("2")

    click(chip("fields.messenger.label"))

    expect(names()).toEqual(["Shop pagefields.messenger.label"])
  })

  test("the URL's channel filters on load (old ?channel= links)", () => {
    mocks.params.value = { channel: "instagram" }

    render()

    expect(names()).toEqual([
      "Shop IGfields.instagram.label",
      "Login IGfields.instagram.label",
    ])
  })

  test("search narrows by name, case-insensitively, within the channel", () => {
    render()
    const input = container.querySelector("input") as HTMLInputElement
    const type = (value: string) =>
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set
        setter?.call(input, value)
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })

    type("SHOP")
    expect(names()).toEqual([
      "Shop numberfields.whatsapp.label",
      "Shop pagefields.messenger.label",
      "Shop IGfields.instagram.label",
    ])

    type("nothing like it")
    expect(container.textContent).toContain("clickToMessageAds.list.noMatch")
    expect(container.querySelector("table")).toBeNull()
  })

  test("a channel filter with no account and no search offers that channel's settings to a super admin only", () => {
    mocks.params.value = { channel: "messenger" }
    const rows = ROWS.filter((account) => account.channel !== "messenger")

    render(true, rows)
    expect(
      control(container, "clickToMessageAds.empty.cta")?.getAttribute("href"),
    ).toBe("/space/ws1/settings/channels/messenger")

    render(false, rows)
    expect(control(container, "clickToMessageAds.empty.cta")).toBeUndefined()
  })
})
