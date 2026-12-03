// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act } from "react"
import { toast } from "sonner"
import { describe, expect, test, vi } from "vitest"
import { WebsitesDialog } from "@/features/meta-business-agent/components/websites-dialog"
import { state } from "./meta-business-agent-panel.mocks"
import { dialogHarness, IDS } from "./meta-business-agent-sources.helpers"

vi.mock("next-intl", async () =>
  (
    await import("./meta-business-agent-sources.helpers")
  ).nextIntlWithFormatterMock(),
)
vi.mock("sonner", async () =>
  (await import("./meta-business-agent-panel.mocks")).sonnerMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/dialog", async () =>
  (await import("./meta-business-agent-panel.mocks")).dialogMock(),
)
vi.mock("@tanstack/react-query", async () =>
  (
    await import("./meta-business-agent-sources.helpers")
  ).reactQueryWithAsyncMock(),
)
vi.mock("@/lib/orpc/query", async () =>
  (await import("./meta-business-agent-panel.mocks")).orpcQueryMock(),
)

const row = (overrides: Record<string, unknown> = {}) => ({
  id: "w-1",
  url: "https://shop.example",
  crawl: "wholeSite",
  status: "ready",
  crawlError: null,
  pagesCrawled: 24,
  lastCrawledAt: new Date("2026-01-01T10:00:00Z"),
  includeSubdomains: [],
  includeUrlPatterns: [],
  excludeSubdomains: [],
  excludeUrlPatterns: ["/admin"],
  urls: [],
  ...overrides,
})
const setWebsites = (websites: unknown[]) => {
  state.queries["mba.listWebsites"] = { data: { websites } }
}

// The mock types the polled data like the overview; the dialog's list differs.
const pollData = (status: string) =>
  ({ state: { data: { websites: [row({ status })] } } }) as never

describe("WebsitesDialog", () => {
  const h = dialogHarness()
  const open = (canManage = true) =>
    h.render(
      <WebsitesDialog
        canManage={canManage}
        inboxId={IDS.inboxId}
        onOpenChange={vi.fn()}
        open
        workspaceId={IDS.workspaceId}
      />,
    )
  const mutate = (name: string) => state.mutations[name].mutate

  test("shows only a skeleton while the list loads", () => {
    state.queries["mba.listWebsites"] = { isPending: true }
    open()

    expect(h.container.querySelector('[data-slot="skeleton"]')).not.toBeNull()
    expect(h.container.querySelector("form")).toBeNull()
    expect(h.text()).not.toContain("metaBusinessAgent.adminOnly")
  })

  test("shows the add form directly when there are no websites", () => {
    setWebsites([])
    open()

    expect(h.field("#mba-website-url")).not.toBeNull()
    expect(h.buttons("actions.cancel")).toHaveLength(0)
    expect(h.container.querySelector("li")).toBeNull()
  })

  test("shows the list error through the shared message map", () => {
    state.queries["mba.listWebsites"] = {
      isError: true,
      error: new ORPCError("metaBusinessAgentRateLimited"),
    }
    open()

    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.errors.rateLimited",
    )
  })

  test("adds a whole site with its skip lists and refreshes the list", async () => {
    setWebsites([])
    open()
    h.type("#mba-website-url", "shop.example")
    h.click(h.buttons("metaBusinessAgent.websites.skipTitle")[0])
    h.type("#mba-website-excludeUrlPatterns", "/blog\n /admin ")
    h.submit()

    const [input, callbacks] = mutate("mba.addWebsite").mock.calls[0]
    expect(input).toEqual({
      ...IDS,
      crawl: "wholeSite",
      url: "https://shop.example",
      includeSubdomains: [],
      includeUrlPatterns: [],
      excludeSubdomains: [],
      excludeUrlPatterns: ["/blog", "/admin"],
    })
    await act(() => callbacks.onSuccess())
    expect(h.invalidatedKeys()).toContain("listWebsites")
    expect(toast.success).toHaveBeenCalledWith("messages.savedSuccessfully")
  })

  test("a list of pages shows and sends its skip lists too", () => {
    setWebsites([])
    open()
    h.type("#mba-website-url", "https://shop.example")
    h.click(h.container.querySelector("#mba-website-crawl-onlyTheseUrls"))
    h.type("#mba-website-pages", "https://shop.example/a")
    h.click(h.buttons("metaBusinessAgent.websites.skipTitle")[0])
    h.type("#mba-website-excludeUrlPatterns", "/private")
    h.submit()

    expect(mutate("mba.addWebsite").mock.calls[0][0]).toMatchObject({
      crawl: "onlyTheseUrls",
      urls: ["https://shop.example/a"],
      excludeUrlPatterns: ["/private"],
    })
  })

  test("adds only the listed pages when that mode is chosen", () => {
    setWebsites([])
    open()
    h.type("#mba-website-url", "https://shop.example")
    h.click(h.container.querySelector("#mba-website-crawl-onlyTheseUrls"))
    h.type("#mba-website-pages", "https://shop.example/a\nshop.example/b")
    h.submit()

    expect(mutate("mba.addWebsite").mock.calls[0][0]).toEqual({
      ...IDS,
      crawl: "onlyTheseUrls",
      url: "https://shop.example",
      urls: ["https://shop.example/a", "https://shop.example/b"],
      includeSubdomains: [],
      includeUrlPatterns: [],
      excludeSubdomains: [],
      excludeUrlPatterns: [],
    })
  })

  test.each([
    ["http://shop.example", "addressNotHttps"],
    ["https://user:secret@shop.example", "addressCredentials"],
    ["https://", "addressInvalid"],
  ])("refuses %s without calling the server", (address, errorKey) => {
    setWebsites([])
    open()
    h.type("#mba-website-url", address)
    h.submit()

    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      `metaBusinessAgent.websites.errors.${errorKey}`,
    )
    expect(mutate("mba.addWebsite")?.mock.calls ?? []).toHaveLength(0)
  })

  test("asks for at least one page in only-these-pages mode", () => {
    setWebsites([])
    open()
    h.type("#mba-website-url", "https://shop.example")
    h.click(h.container.querySelector("#mba-website-crawl-onlyTheseUrls"))
    h.submit()

    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.websites.errors.pagesRequired",
    )
  })

  test("keeps the form and shows the server error when adding fails", async () => {
    setWebsites([])
    open()
    h.type("#mba-website-url", "https://shop.example")
    h.submit()
    const [, callbacks] = mutate("mba.addWebsite").mock.calls[0]

    await act(() => callbacks.onError(new ORPCError("metaBusinessAgentBusy")))

    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.errors.busy",
    )
    expect(h.field("#mba-website-url").value).toBe("https://shop.example")
    expect(h.invalidatedKeys()).toContain("listWebsites")
  })

  test("disables the form while a save is pending", () => {
    setWebsites([])
    state.pending["mba.addWebsite"] = true
    open()

    expect(h.field("#mba-website-url").disabled).toBe(true)
  })

  test("shows each status in plain language", () => {
    const base = { pagesCrawled: null, lastCrawledAt: null }
    setWebsites([
      row({ ...base, id: "1", status: "waitingToStart" }),
      row({ ...base, id: "2", status: "reading" }),
      row({ ...base, id: "3", status: "readyNoData" }),
      row({
        ...base,
        id: "4",
        status: "failed",
        crawlError: "blocked by robots",
      }),
    ])
    open()
    const lines = Array.from(h.container.querySelectorAll("li")).map(
      (item) => item.querySelector("p + p")?.textContent ?? "",
    )

    expect(lines[0]).toContain("status.waitingToStart")
    expect(lines[1]).toContain("status.reading")
    expect(lines[2]).toContain("status.readyNoData")
    expect(lines[3]).toContain("status.failed")
    // Meta's own text is kept for technical details, not the first thing read.
    expect(lines[3]).not.toContain("blocked by robots")
    expect(h.text()).not.toContain("blocked by robots")
    h.click(h.buttons("websites.technicalDetails")[0])
    expect(h.text()).toContain("blocked by robots")
  })

  test("shows page count and relative read time for a ready site", () => {
    setWebsites([row()])
    open()

    expect(h.text()).toContain("status.ready")
    expect(h.text()).toContain('"count":24')
    expect(h.text()).toContain('"time":"2 hours ago"')
  })

  test("retry re-saves the same fields and refreshes the list", async () => {
    setWebsites([row({ status: "failed", crawlError: "blocked" })])
    open()
    h.click(h.buttons("actions.retry")[0])

    const [input, callbacks] = mutate("mba.updateWebsite").mock.calls[0]
    expect(input).toEqual({
      ...IDS,
      websiteId: "w-1",
      crawl: "wholeSite",
      url: "https://shop.example",
      includeSubdomains: [],
      includeUrlPatterns: [],
      excludeSubdomains: [],
      excludeUrlPatterns: ["/admin"],
    })
    await act(() => callbacks.onSuccess())
    expect(h.invalidatedKeys()).toContain("listWebsites")
  })

  test("a failed retry is a toast and still refreshes the list", async () => {
    setWebsites([row({ status: "failed", crawlError: "blocked" })])
    open()
    h.click(h.buttons("actions.retry")[0])
    const [, callbacks] = mutate("mba.updateWebsite").mock.calls[0]

    await act(() => callbacks.onError(new ORPCError("metaBusinessAgentBusy")))

    expect(toast.error).toHaveBeenCalledWith("metaBusinessAgent.errors.busy")
    expect(h.invalidatedKeys()).toContain("listWebsites")
  })

  test("editing loads the row, warns that saving restarts reading and updates it", () => {
    setWebsites([row()])
    open()
    h.click(h.byLabel("metaBusinessAgent.websites.editWebsite"))

    expect(h.field("#mba-website-url").value).toBe("https://shop.example")
    expect(h.text()).toContain("metaBusinessAgent.websites.savingRestarts")
    h.type("#mba-website-url", "https://other.example")
    h.submit()
    expect(mutate("mba.updateWebsite").mock.calls[0][0]).toMatchObject({
      ...IDS,
      websiteId: "w-1",
      url: "https://other.example",
    })
  })

  test("removes a website and refreshes the list", async () => {
    setWebsites([row()])
    open()
    h.click(h.byLabel("metaBusinessAgent.websites.removeWebsite"))
    expect(mutate("mba.removeWebsite")).not.toHaveBeenCalled()
    h.click(h.buttons("confirmRemove.confirm")[0])

    const [input, callbacks] = mutate("mba.removeWebsite").mock.calls[0]
    expect(input).toEqual({ ...IDS, websiteId: "w-1" })
    await act(() => callbacks.onSuccess())
    expect(h.invalidatedKeys()).toContain("listWebsites")
  })

  test("Cancel in the remove confirm keeps the website", () => {
    setWebsites([row()])
    open()
    h.click(h.byLabel("metaBusinessAgent.websites.removeWebsite"))
    expect(h.text()).toContain("confirmRemove.title")
    h.click(h.buttons("actions.cancel")[0])

    expect(h.text()).not.toContain("confirmRemove.title")
    expect(mutate("mba.removeWebsite")).not.toHaveBeenCalled()
  })

  test("polls while a site is being read and stops when all are done", () => {
    setWebsites([row({ status: "reading" })])
    open()
    const poll = state.queryOptions["mba.listWebsites"].refetchInterval

    expect(poll?.(pollData("reading"))).toBe(5000)
    expect(poll?.(pollData("ready"))).toBe(false)
  })

  test("a read Meta has run for over an hour is still polled: it can finish", () => {
    setWebsites([row({ status: "stillReading" })])
    open()
    const poll = state.queryOptions["mba.listWebsites"].refetchInterval

    expect(poll?.(pollData("stillReading"))).toBe(5000)
  })

  test("offers Check again once polling has given up", () => {
    vi.useFakeTimers()
    setWebsites([row({ status: "reading" })])
    open()
    const poll = state.queryOptions["mba.listWebsites"].refetchInterval
    poll?.(pollData("reading"))
    vi.advanceTimersByTime(2 * 60 * 1000)
    open()

    expect(poll?.(pollData("reading"))).toBe(false)
    h.click(h.buttons("metaBusinessAgent.checkAgain")[0])
    expect(state.refetch).toHaveBeenCalledTimes(1)
  })

  test("saving a site starts a fresh polling window", async () => {
    vi.useFakeTimers()
    setWebsites([row({ status: "reading" })])
    open()
    const poll = state.queryOptions["mba.listWebsites"].refetchInterval
    poll?.(pollData("reading"))
    vi.advanceTimersByTime(2 * 60 * 1000)
    expect(poll?.(pollData("reading"))).toBe(false)
    h.click(h.byLabel("metaBusinessAgent.websites.editWebsite"))
    h.submit()
    const [, callbacks] = mutate("mba.updateWebsite").mock.calls[0]
    await act(() => callbacks.onSuccess())

    expect(poll?.(pollData("reading"))).toBe(5000)
  })

  test("members see the list read-only with the admin-only note", () => {
    setWebsites([row({ status: "failed", crawlError: "blocked" })])
    open(false)

    expect(h.container.querySelector("form")).toBeNull()
    expect(h.buttons("actions.retry")).toHaveLength(0)
    expect(h.byLabel("metaBusinessAgent.websites.editWebsite")).toBeUndefined()
    expect(
      h.byLabel("metaBusinessAgent.websites.removeWebsite"),
    ).toBeUndefined()
    expect(h.text()).toContain("metaBusinessAgent.adminOnly")
  })
})
