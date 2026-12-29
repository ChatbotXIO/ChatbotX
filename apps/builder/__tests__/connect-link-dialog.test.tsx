// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import type { ReactElement } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const api = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  rotate: vi.fn(),
  revoke: vi.fn(),
}))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))

vi.mock("@/lib/orpc/orpc", () => ({
  client: { connectLinkBundlesAPI: api },
}))
vi.mock("sonner", () => ({ toast }))

const { ConnectLinkList } = await import(
  "../src/features/connect-links/components/connect-link-list"
)
const { ConnectLinkDetail } = await import(
  "../src/features/connect-links/components/connect-link-detail"
)
const { ConnectLinkDialog } = await import(
  "../src/features/connect-links/components/connect-link-dialog"
)
const { connectLinkErrorKey } = await import(
  "../src/features/connect-links/lib/use-connect-link-feedback"
)

const DEFAULT_NAME = /^Link .*20/
const IN_THE_FUTURE = /\bin \d/
const NOW = "2026-12-28T10:00:00.000Z"

const summary = (overrides: Record<string, unknown> = {}) => ({
  id: "l1",
  name: "Spring campaign",
  status: "active",
  providers: ["messenger", "instagram"],
  unavailableProviders: [],
  revision: 3,
  connectedAccountCount: 2,
  lastOpenedAt: null,
  expiresAt: null,
  createdAt: NOW,
  ...overrides,
})
const detail = (overrides: Record<string, unknown> = {}) => ({
  ...summary(),
  url: "https://app.test/connect-link/cbx_clb_secret",
  connectableProviders: ["messenger", "instagram", "tiktok"],
  notSetUpProviders: [],
  ...overrides,
})
const page = (data: object[], nextCursor: string | null = null) => ({
  data,
  nextCursor,
})
const orpcError = (code: string, status = 409) =>
  new ORPCError(code, { status, message: "English server text" })

let container: HTMLDivElement
let root: Root
let queryClient: QueryClient

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  // jsdom has no PointerEvent, which the checkbox primitive's click handler builds.
  window.PointerEvent ??= class PointerEvent extends MouseEvent {} as never
  vi.clearAllMocks()
  Object.assign(navigator, {
    clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
  })
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ""
})

const render = async (element: ReactElement) => {
  await act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <QueryClientProvider client={queryClient}>
          {element}
        </QueryClientProvider>
      </NextIntlClientProvider>,
    )
  })
}
/** Lets queued query and mutation promises finish, then React re-render. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

const buttons = () => Array.from(document.body.querySelectorAll("button"))
const button = (name: string | RegExp) => {
  const found = buttons().find((candidate) => {
    const label =
      candidate.getAttribute("aria-label") ?? candidate.textContent ?? ""
    return typeof name === "string" ? label === name : name.test(label)
  })
  if (!found) {
    throw new Error(`No button "${name}"`)
  }
  return found
}
const hasButton = (name: string | RegExp) => {
  try {
    button(name)
    return true
  } catch {
    return false
  }
}
const click = async (element: HTMLElement) => {
  await act(async () => element.click())
  await settle()
}
const text = () => document.body.textContent ?? ""

const checkbox = (label: string) => {
  const row = Array.from(document.body.querySelectorAll("label")).find(
    (candidate) => candidate.textContent?.includes(label),
  )
  const box = row?.querySelector<HTMLElement>("[role=checkbox]")
  if (!box) {
    throw new Error(`No checkbox "${label}"`)
  }
  return box
}
const isDisabled = (element: HTMLElement) =>
  element.hasAttribute("disabled") ||
  element.getAttribute("aria-disabled") === "true" ||
  element.hasAttribute("data-disabled")
const isTicked = (element: HTMLElement) =>
  element.getAttribute("aria-checked") === "true"

/** Types into the name field the way a person does: focus, edit, leave. */
const editName = async (value: string) => {
  const input = document.getElementById("connect-link-name") as HTMLInputElement
  await act(() => input.focus())
  await act(() => {
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    setValue?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  await act(async () => input.blur())
  await settle()
  return input
}

describe("link list", () => {
  const renderList = (onOpenLink = vi.fn()) =>
    render(<ConnectLinkList onOpenLink={onOpenLink} workspaceId="ws-1" />)

  test("while loading it shows the skeleton only, never the empty text", async () => {
    api.list.mockReturnValue(new Promise(() => undefined))
    await renderList()

    expect(container.querySelector("[aria-busy=true]")).not.toBeNull()
    expect(text()).not.toContain(messages.connectLinkDialog.emptyDescription)
    expect(hasButton("Create link")).toBe(false)
  })

  test("with no links it explains and offers Create link", async () => {
    api.list.mockResolvedValue(page([]))
    await renderList()
    await settle()

    expect(text()).toContain(messages.connectLinkDialog.emptyDescription)
    expect(hasButton("Create link")).toBe(true)
  })

  test("a failed load says so and Retry loads again", async () => {
    api.list.mockRejectedValueOnce(new Error("boom"))
    api.list.mockResolvedValueOnce(page([summary()]))
    await renderList()
    await settle()

    expect(text()).toContain(messages.connectLinkDialog.listError)
    await click(button("Retry"))
    expect(text()).toContain("Spring campaign")
  })

  test("each row shows name, channels, last opened, accounts and status; only active rows have actions", async () => {
    api.list.mockResolvedValue(
      page([
        summary({
          lastOpenedAt: new Date(Date.now() - 3_600_000).toISOString(),
        }),
        summary({
          id: "l2",
          name: "Old link",
          status: "turned_off",
          connectedAccountCount: 1,
        }),
        summary({ id: "l3", name: "Gone link", status: "expired" }),
      ]),
    )
    await renderList()
    await settle()

    const rows = Array.from(container.querySelectorAll("li"))
    const [active, turnedOff, expired] = rows
    expect(active?.textContent).toContain("Spring campaign")
    expect(active?.textContent).toContain("Facebook Messenger")
    expect(active?.textContent).toContain("hour ago")
    expect(active?.textContent).toContain("2 accounts connected")
    expect(active?.textContent).toContain("Active")
    expect(turnedOff?.textContent).toContain("1 account connected")
    expect(turnedOff?.textContent).toContain("Never")
    expect(turnedOff?.textContent).toContain("Turned off")
    expect(expired?.textContent).toContain("Expired")
    expect(active?.querySelectorAll("button").length).toBe(4)
    expect(turnedOff?.querySelectorAll("button").length).toBe(0)
    expect(expired?.querySelectorAll("button").length).toBe(0)
    expect(text()).not.toContain("revision")
  })

  test("Load more fetches the next page by cursor and appends it", async () => {
    api.list.mockResolvedValueOnce(page([summary()], "cursor-2"))
    api.list.mockResolvedValueOnce(
      page([summary({ id: "l9", name: "Second page" })]),
    )
    await renderList()
    await settle()

    await click(button("Load more"))

    expect(api.list.mock.calls[1]?.[0]).toMatchObject({ cursor: "cursor-2" })
    expect(text()).toContain("Spring campaign")
    expect(text()).toContain("Second page")
    expect(hasButton("Load more")).toBe(false)
  })

  test("Copy reads the url only when pressed and puts it on the clipboard", async () => {
    api.list.mockResolvedValue(page([summary()]))
    api.get.mockResolvedValue(detail())
    await renderList()
    await settle()
    expect(api.get).not.toHaveBeenCalled()

    await click(button("Copy: Spring campaign"))

    expect(api.get).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "l1" },
      expect.anything(),
    )
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      "https://app.test/connect-link/cbx_clb_secret",
    )
  })

  describe("Copy where the clipboard takes a promise (Safari)", () => {
    const write = vi.fn()
    beforeEach(() => {
      write.mockReset().mockResolvedValue(undefined)
      Object.assign(navigator.clipboard, { write })
      Object.assign(globalThis, {
        ClipboardItem: class {
          items: Record<string, Promise<Blob>>
          constructor(items: Record<string, Promise<Blob>>) {
            this.items = items
          }
        },
      })
    })
    afterEach(() => {
      Reflect.deleteProperty(globalThis, "ClipboardItem")
    })

    test("the write starts inside the click, before the url has arrived", async () => {
      let resolveGet: (value: object) => void = () => undefined
      api.get.mockReturnValue(
        new Promise((resolve) => {
          resolveGet = resolve
        }),
      )
      api.list.mockResolvedValue(page([summary()]))
      await renderList()
      await settle()

      // Synchronously, in the click itself: the fetch has not finished.
      act(() => button("Copy: Spring campaign").click())
      expect(write).toHaveBeenCalledTimes(1)
      expect(navigator.clipboard.writeText).not.toHaveBeenCalled()

      await act(async () => resolveGet(detail()))
      const [[items]] = write.mock.calls as [
        [{ items: Record<string, Promise<Blob>> }[]],
      ]
      const blob = await items[0]?.items["text/plain"]
      const written = await new Promise<string>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.readAsText(blob as Blob)
      })
      expect(written).toBe("https://app.test/connect-link/cbx_clb_secret")
      expect(toast.error).not.toHaveBeenCalled()
    })

    test("a clipboard that refuses the write says the link could not be copied", async () => {
      write.mockRejectedValue(new Error("denied"))
      api.get.mockResolvedValue(detail())
      api.list.mockResolvedValue(page([summary()]))
      await renderList()
      await settle()

      await click(button("Copy: Spring campaign"))

      expect(toast.error).toHaveBeenCalledWith(
        messages.connectLinkDialog.copyFailed,
      )
    })
  })

  test("Copy where writeText is refused says the link could not be copied", async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValue(
      new Error("denied"),
    )
    api.list.mockResolvedValue(page([summary()]))
    api.get.mockResolvedValue(detail())
    await renderList()
    await settle()

    await click(button("Copy: Spring campaign"))

    expect(toast.error).toHaveBeenCalledWith(
      messages.connectLinkDialog.copyFailed,
    )
  })

  test("Copy on a link that was turned off meanwhile says so and reloads the list", async () => {
    api.list.mockResolvedValue(page([summary()]))
    api.get.mockResolvedValue(detail({ status: "turned_off", url: null }))
    await renderList()
    await settle()
    const listCalls = api.list.mock.calls.length

    await click(button("Copy: Spring campaign"))

    expect(toast.error).toHaveBeenCalledWith(
      messages.connectLinkDialog.errorUnavailable,
    )
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
    expect(api.list.mock.calls.length).toBeGreaterThan(listCalls)
  })

  test("Copy when the link cannot be read says why instead of staying silent", async () => {
    api.list.mockResolvedValue(page([summary()]))
    api.get.mockRejectedValue(orpcError("notFound", 404))
    await renderList()
    await settle()

    await click(button("Copy: Spring campaign"))

    expect(toast.error).toHaveBeenCalledWith(
      messages.connectLinkDialog.errorNotFound,
    )
  })

  test("a failed Load more says so and the button stays to try again", async () => {
    api.list.mockResolvedValueOnce(page([summary()], "cursor-2"))
    api.list.mockRejectedValueOnce(new Error("offline"))
    await renderList()
    await settle()

    await click(button("Load more"))

    expect(text()).toContain(messages.connectLinkDialog.loadMoreFailed)
    expect(text()).toContain("Spring campaign")
    expect(hasButton("Load more")).toBe(true)
  })

  test("last opened never reads as in the future", async () => {
    api.list.mockResolvedValue(
      page([
        summary({ lastOpenedAt: new Date(Date.now() + 60_000).toISOString() }),
      ]),
    )
    await renderList()
    await settle()

    expect(text()).not.toMatch(IN_THE_FUTURE)
  })

  test("New link asks first: Cancel does nothing, Confirm re-keys with the revision and reloads the list", async () => {
    api.list.mockResolvedValue(page([summary()]))
    api.rotate.mockResolvedValue(detail({ revision: 4 }))
    await renderList()
    await settle()

    await click(button("New link: Spring campaign"))
    expect(text()).toContain('Get a new link for "Spring campaign"?')
    await click(button("Cancel"))
    expect(api.rotate).not.toHaveBeenCalled()

    await click(button("New link: Spring campaign"))
    const listCalls = api.list.mock.calls.length
    await click(button("Get new link"))

    expect(api.rotate).toHaveBeenCalledTimes(1)
    expect(api.rotate.mock.calls[0]?.[0]).toEqual({
      workspaceId: "ws-1",
      id: "l1",
      expectedRevision: 3,
    })
    expect(api.list.mock.calls.length).toBeGreaterThan(listCalls)
    expect(toast.success).toHaveBeenCalledWith(
      messages.connectLinkDialog.newLinkDone,
    )
  })

  test("Turn off asks first: Cancel does nothing, Confirm revokes and reloads the list", async () => {
    api.list.mockResolvedValue(page([summary()]))
    api.revoke.mockResolvedValue(summary({ status: "turned_off" }))
    await renderList()
    await settle()

    await click(button("Turn off: Spring campaign"))
    expect(text()).toContain(messages.connectLinkDialog.turnOffDescription)
    await click(button("Cancel"))
    expect(api.revoke).not.toHaveBeenCalled()

    await click(button("Turn off: Spring campaign"))
    const listCalls = api.list.mock.calls.length
    await click(button("Turn off"))

    expect(api.revoke.mock.calls[0]?.[0]).toEqual({
      workspaceId: "ws-1",
      id: "l1",
    })
    expect(api.list.mock.calls.length).toBeGreaterThan(listCalls)
  })

  test("New link on an out-of-date row says it changed elsewhere and reloads", async () => {
    api.list.mockResolvedValue(page([summary()]))
    api.rotate.mockRejectedValue(orpcError("connectLinkBundleStale"))
    await renderList()
    await settle()

    await click(button("New link: Spring campaign"))
    const listCalls = api.list.mock.calls.length
    await click(button("Get new link"))

    expect(toast.error).toHaveBeenCalledWith(
      messages.connectLinkDialog.errorStale,
    )
    expect(api.list.mock.calls.length).toBeGreaterThan(listCalls)
  })

  test("Create link opens the new link with its url already known", async () => {
    const onOpenLink = vi.fn()
    api.list.mockResolvedValue(page([]))
    api.create.mockResolvedValue(detail({ id: "new1" }))
    await renderList(onOpenLink)
    await settle()

    await click(button("Create link"))

    expect(api.create.mock.calls[0]?.[0]).toEqual({
      workspaceId: "ws-1",
      name: expect.stringMatching(DEFAULT_NAME),
    })
    expect(onOpenLink).toHaveBeenCalledWith("new1")
    expect(
      queryClient.getQueriesData({
        queryKey: [["connectLinkBundlesAPI", "get"]],
      }).length,
    ).toBeGreaterThan(0)
  })

  test.each([
    ["connectLinkBundleLimitReached", "errorLimitReached"],
    ["connectLinkNoChannelAvailable", "errorNoChannel"],
  ] as const)("Create link failing with %s tells the person in plain words", async (code, key) => {
    const onOpenLink = vi.fn()
    api.list.mockResolvedValue(page([]))
    api.create.mockRejectedValue(orpcError(code))
    await renderList(onOpenLink)
    await settle()

    await click(button("Create link"))

    expect(toast.error).toHaveBeenCalledWith(messages.connectLinkDialog[key])
    expect(toast.error).not.toHaveBeenCalledWith("English server text")
    expect(onOpenLink).not.toHaveBeenCalled()
  })
})

describe("link detail", () => {
  const renderDetail = async (link: object = detail(), onBack = vi.fn()) => {
    api.get.mockResolvedValue(link)
    await render(
      <ConnectLinkDetail linkId="l1" onBack={onBack} workspaceId="ws-1" />,
    )
    await settle()
    return onBack
  }

  test("while loading it shows the skeleton only", async () => {
    api.get.mockReturnValue(new Promise(() => undefined))
    await render(
      <ConnectLinkDetail linkId="l1" onBack={vi.fn()} workspaceId="ws-1" />,
    )

    expect(container.querySelector("[aria-busy=true]")).not.toBeNull()
    expect(container.querySelector("[role=checkbox]")).toBeNull()
  })

  test("shows the link, when it was last opened and every channel with the link's own ticked", async () => {
    await renderDetail()

    expect(
      (document.getElementById("connect-link-url") as HTMLInputElement).value,
    ).toBe("https://app.test/connect-link/cbx_clb_secret")
    expect(text()).toContain("Never")
    expect(isTicked(checkbox("Facebook Messenger"))).toBe(true)
    expect(isTicked(checkbox("Instagram"))).toBe(true)
    expect(isTicked(checkbox("TikTok"))).toBe(false)
  })

  test("a link that never expires says it lasts until turned off", async () => {
    await renderDetail(detail({ expiresAt: null }))
    expect(text()).toContain(messages.connectLinkDialog.noExpiry)
  })

  test("Copy puts the link on the clipboard", async () => {
    await renderDetail()
    await click(button("Copy"))
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      "https://app.test/connect-link/cbx_clb_secret",
    )
  })

  test("a change saves at once with the revision shown, and the checkboxes stay off until the new revision is read; a second click is not sent", async () => {
    let finishSave: (value: object) => void = () => undefined
    api.update.mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve
      }),
    )
    await renderDetail()

    await click(checkbox("TikTok"))

    expect(api.update).toHaveBeenCalledTimes(1)
    expect(api.update.mock.calls[0]?.[0]).toEqual({
      workspaceId: "ws-1",
      id: "l1",
      expectedRevision: 3,
      providers: ["messenger", "instagram", "tiktok"],
    })
    expect(isTicked(checkbox("TikTok"))).toBe(true)
    expect(isDisabled(checkbox("Facebook Messenger"))).toBe(true)
    expect(text()).toContain(messages.connectLinkDialog.saving)

    await click(checkbox("Facebook Messenger"))
    expect(api.update).toHaveBeenCalledTimes(1)

    api.get.mockResolvedValue(
      detail({ revision: 4, providers: ["messenger", "instagram", "tiktok"] }),
    )
    await act(async () => finishSave(summary({ revision: 4 })))
    await settle()
    expect(isDisabled(checkbox("Facebook Messenger"))).toBe(false)

    await click(checkbox("Facebook Messenger"))
    expect(api.update).toHaveBeenCalledTimes(2)
    expect(api.update.mock.calls[1]?.[0]).toMatchObject({
      expectedRevision: 4,
      providers: ["instagram", "tiktok"],
    })
  })

  test("the last ticked channel cannot be unticked and the person is told why", async () => {
    await renderDetail(detail({ providers: ["messenger"] }))

    expect(isDisabled(checkbox("Facebook Messenger"))).toBe(true)
    expect(text()).toContain(messages.connectLinkDialog.channelsLastHint)
    await click(checkbox("Facebook Messenger"))
    expect(api.update).not.toHaveBeenCalled()
  })

  test("a channel the workspace cannot connect now is marked with the reason", async () => {
    await renderDetail(
      detail({
        connectableProviders: ["messenger", "instagram"],
        providers: ["messenger", "instagram", "tiktok"],
        unavailableProviders: ["tiktok"],
      }),
    )

    expect(checkbox("TikTok").closest("label")?.textContent).toContain(
      messages.connectLinkDialog.channelUnavailable,
    )
    expect(
      checkbox("Facebook Messenger").closest("label")?.textContent,
    ).not.toContain(messages.connectLinkDialog.channelUnavailable)
  })

  test("an offered channel that is not set up yet is shown disabled with the reason, and a hidden one is not shown at all", async () => {
    await renderDetail(
      detail({
        connectableProviders: ["messenger", "instagram"],
        notSetUpProviders: ["tiktok"],
        providers: ["messenger", "instagram"],
      }),
    )

    expect(isDisabled(checkbox("TikTok"))).toBe(true)
    expect(checkbox("TikTok").closest("label")?.textContent).toContain(
      messages.connectLinkDialog.channelNotSetUp,
    )
    await click(checkbox("TikTok"))
    expect(api.update).not.toHaveBeenCalled()
    // A channel the tenant hides is in neither list.
    expect(() => checkbox("Threads")).toThrow()
  })

  test("a not-set-up channel that is already on the link can still be unticked", async () => {
    api.update.mockResolvedValue(summary())
    await renderDetail(
      detail({
        connectableProviders: ["messenger"],
        notSetUpProviders: ["tiktok"],
        providers: ["messenger", "tiktok"],
        unavailableProviders: ["tiktok"],
      }),
    )

    expect(isDisabled(checkbox("TikTok"))).toBe(false)
    expect(checkbox("TikTok").closest("label")?.textContent).toContain(
      messages.connectLinkDialog.channelUnavailable,
    )
    await click(checkbox("TikTok"))
    expect(api.update.mock.calls[0]?.[0]).toMatchObject({
      providers: ["messenger"],
    })
  })

  test("an unavailable channel that is ticked can still be removed", async () => {
    api.update.mockResolvedValue(summary())
    await renderDetail(
      detail({
        connectableProviders: ["messenger"],
        providers: ["messenger", "tiktok"],
        unavailableProviders: ["tiktok"],
      }),
    )

    expect(isDisabled(checkbox("TikTok"))).toBe(false)
    await click(checkbox("TikTok"))

    expect(api.update.mock.calls[0]?.[0]).toMatchObject({
      providers: ["messenger"],
    })
  })

  test("two tabs: a stale revision reloads the link and says it changed elsewhere", async () => {
    api.update.mockRejectedValue(orpcError("connectLinkBundleStale"))
    await renderDetail()
    api.get.mockClear()
    api.get.mockResolvedValue(detail({ revision: 5, providers: ["messenger"] }))

    await click(checkbox("TikTok"))

    expect(toast.error).toHaveBeenCalledWith(
      messages.connectLinkDialog.errorStale,
    )
    expect(api.get).toHaveBeenCalled()
    expect(isTicked(checkbox("Instagram"))).toBe(false)
    expect(isDisabled(checkbox("Facebook Messenger"))).toBe(true)
  })

  test("renaming saves the trimmed name when the field is left", async () => {
    api.update.mockResolvedValue(summary())
    await renderDetail()
    expect(
      (document.getElementById("connect-link-name") as HTMLInputElement)
        .maxLength,
    ).toBe(80)

    await editName("  Summer  ")

    expect(api.update.mock.calls[0]?.[0]).toEqual({
      workspaceId: "ws-1",
      id: "l1",
      expectedRevision: 3,
      name: "Summer",
    })
  })

  test("an emptied name is put back instead of saved", async () => {
    await renderDetail()

    const input = await editName("   ")

    expect(api.update).not.toHaveBeenCalled()
    expect(input.value).toBe("Spring campaign")
  })

  test.each([
    ["turned_off", "statusTurnedOffNotice"],
    ["expired", "statusExpiredNotice"],
  ] as const)("a %s link is read-only: notice, no url, nothing to change", async (status, key) => {
    await renderDetail(detail({ status, url: null }))

    expect(text()).toContain(messages.connectLinkDialog[key])
    expect(document.getElementById("connect-link-url")).toBeNull()
    expect(
      (document.getElementById("connect-link-name") as HTMLInputElement)
        .disabled,
    ).toBe(true)
    expect(isDisabled(checkbox("Facebook Messenger"))).toBe(true)
    expect(isDisabled(checkbox("TikTok"))).toBe(true)
    expect(hasButton("Turn off")).toBe(false)
    expect(hasButton("New link")).toBe(false)
  })

  test("New link and Turn off wait while a change is saving, so they cannot send an old revision", async () => {
    api.update.mockReturnValue(new Promise(() => undefined))
    await renderDetail()

    await click(checkbox("TikTok"))

    expect(isDisabled(button("New link"))).toBe(true)
    expect(isDisabled(button("Turn off"))).toBe(true)
  })

  test("ticking a channel that just stopped being connectable says so and reloads which channels are offered", async () => {
    api.update.mockRejectedValue(
      orpcError("connectLinkProviderNotConnectable", 422),
    )
    await renderDetail()
    api.get.mockClear()
    api.get.mockResolvedValue(
      detail({ connectableProviders: ["messenger", "instagram"] }),
    )

    await click(checkbox("TikTok"))

    expect(toast.error).toHaveBeenCalledWith(
      messages.connectLinkDialog.errorProviderNotConnectable,
    )
    expect(api.get).toHaveBeenCalled()
    expect(() => checkbox("TikTok")).toThrow()
  })

  test("Turn off from here asks first, then goes back at once, without flashing the turned-off state", async () => {
    api.revoke.mockResolvedValue(summary({ status: "turned_off" }))
    const onBack = await renderDetail()
    let backedBeforeReload = false
    api.get.mockImplementation(() => {
      backedBeforeReload = onBack.mock.calls.length > 0
      return Promise.resolve(detail({ status: "turned_off", url: null }))
    })

    await click(button("Turn off"))
    expect(api.revoke).not.toHaveBeenCalled()
    // The page's own button stays behind the dialog; the confirm button is the last one.
    const turnOffButtons = buttons().filter(
      (candidate) => candidate.textContent === "Turn off",
    )
    await click(turnOffButtons.at(-1) as HTMLButtonElement)

    expect(api.revoke).toHaveBeenCalledTimes(1)
    expect(onBack).toHaveBeenCalled()
    expect(backedBeforeReload).toBe(true)
  })

  test("a link that no longer exists says so with a way back", async () => {
    api.get.mockRejectedValue(orpcError("notFound", 404))
    const onBack = vi.fn()
    await render(
      <ConnectLinkDetail linkId="l1" onBack={onBack} workspaceId="ws-1" />,
    )
    await settle()

    expect(text()).toContain(messages.connectLinkDialog.detailError)
    await click(button("All links"))
    expect(onBack).toHaveBeenCalled()
  })
})

describe("dialog", () => {
  test("the Connect link button is there with no channel passed in, and the old provider dropdown is gone", async () => {
    api.list.mockResolvedValue(page([]))
    await render(<ConnectLinkDialog workspaceId="ws-1" />)

    await click(button("Connect link"))
    await settle()

    expect(text()).toContain(messages.connectLinkDialog.emptyDescription)
    expect(document.body.querySelector("[role=combobox]")).toBeNull()
    expect(text()).not.toContain("Account type")
  })

  test("Edit opens the link and All links comes back to the list", async () => {
    api.list.mockResolvedValue(page([summary()]))
    api.get.mockResolvedValue(detail())
    await render(<ConnectLinkDialog workspaceId="ws-1" />)
    await click(button("Connect link"))
    await settle()

    await click(button("Edit: Spring campaign"))
    expect(document.getElementById("connect-link-url")).not.toBeNull()

    expect(
      document.activeElement?.contains(
        document.getElementById("connect-link-url"),
      ),
    ).toBe(true)

    await click(button("All links"))
    expect(document.getElementById("connect-link-url")).toBeNull()
    expect(document.activeElement?.textContent).toContain("Spring campaign")
    expect(text()).toContain("Spring campaign")
  })
})

test("an error without a known code gets the generic sentence, never the server text", () => {
  expect(connectLinkErrorKey(orpcError("validation", 422))).toBe("errorGeneric")
  expect(connectLinkErrorKey(new Error("boom"))).toBe("errorGeneric")
})
