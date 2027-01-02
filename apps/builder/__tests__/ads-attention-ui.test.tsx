// @vitest-environment jsdom

import type {
  AttentionItem,
  ListAttentionOutput,
} from "@chatbotx.io/business/ads-attention/schema"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsAttentionBanners } from "@/features/ads/components/ads-attention-banners"
import { AdsAttentionCard } from "@/features/ads/components/ads-attention-card"

const mocks = vi.hoisted(() => ({ listAttention: vi.fn() }))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({
    relativeTime: () => "2 hours ago",
    dateTime: () => "Dec 26",
  }),
}))
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: { adsAPI: { listAttention: mocks.listAttention } },
}))

const item = (overrides: Partial<AttentionItem>): AttentionItem => ({
  id: "1",
  kind: "rejected",
  network: "meta",
  adAccountId: "act_1",
  adAccountName: "Shop A",
  subject: { level: "ad", key: "a1", name: "Red dress" },
  reasonCode: "DISAPPROVED",
  openedAt: "2026-12-26T10:00:00.000Z",
  episodeId: "11",
  fixUrl: null,
  ...overrides,
})
const ACCOUNT = { level: "account", key: "act_1", name: null } as const
const page = (
  data: AttentionItem[],
  nextCursor: string | null = null,
): ListAttentionOutput => ({ data, nextCursor })

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  mocks.listAttention.mockReset()
  window.localStorage.clear()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (node: ReactNode) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>,
    )
  })
}
const settled = (text: string) =>
  vi.waitFor(() => expect(container.textContent).toContain(text))
const control = (label: string) =>
  Array.from(container.querySelectorAll("button, a")).find(
    (element) =>
      element.textContent?.trim() === label ||
      element.getAttribute("aria-label") === label,
  ) as HTMLElement | undefined

describe("AdsAttentionCard", () => {
  test("shows only a skeleton while loading", () => {
    mocks.listAttention.mockReturnValue(new Promise(() => undefined))
    render(<AdsAttentionCard canManage workspaceId="ws-1" />)
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(container.textContent).not.toContain("ads.attention.loadFailed")
  })

  test("renders nothing when no item is open", async () => {
    mocks.listAttention.mockResolvedValue(page([]))
    render(<AdsAttentionCard canManage workspaceId="ws-1" />)
    await vi.waitFor(() => expect(mocks.listAttention).toHaveBeenCalled())
    await vi.waitFor(() => expect(container.innerHTML).toBe(""))
  })

  test("an error offers a retry that reads again", async () => {
    mocks.listAttention.mockRejectedValueOnce(new Error("boom"))
    mocks.listAttention.mockResolvedValue(page([item({})]))
    render(<AdsAttentionCard canManage workspaceId="ws-1" />)
    await settled("ads.attention.loadFailed")
    act(() => control("actions.retry")?.click())
    await settled("Red dress")
    expect(container.textContent).not.toContain("ads.attention.loadFailed")
  })

  test("lists items most urgent first with name, account, reason; Reconnect only for a manager; no guessed Ads Manager link", async () => {
    mocks.listAttention.mockResolvedValue(
      page([
        item({ id: "ad", episodeId: "1" }),
        item({
          id: "acc",
          kind: "reconnect",
          subject: ACCOUNT,
          reasonCode: "reconnectRequired",
          episodeId: "2",
        }),
      ]),
    )
    render(<AdsAttentionCard canManage workspaceId="ws-1" />)
    await settled("ads.attention.showAll")
    act(() => control("ads.attention.showAll")?.click())
    const rows = Array.from(container.querySelectorAll("li"))
    expect(rows[0]?.textContent).toContain(
      "webhooks.adsAttention.kinds.reconnect",
    )
    expect(rows[0]?.textContent).toContain("ads.attention.reasons.reconnect")
    expect(rows[1]?.textContent).toContain(
      "Meta · Shop A · ads.attention.levels.ad",
    )
    expect(rows[1]?.textContent).toContain("ads.attention.reasons.rejected")
    expect(
      Array.from(container.querySelectorAll("a")).map((a) =>
        a.getAttribute("href"),
      ),
    ).toEqual(["/space/ws-1/ads/connections"])
    expect(container.textContent).not.toContain("ads.attention.openAdsManager")
  })

  test("a view-only member gets no Reconnect; a documented fix link opens the network", async () => {
    mocks.listAttention.mockResolvedValue(
      page([
        item({ kind: "reconnect", subject: ACCOUNT }),
        item({ id: "2", fixUrl: "https://example.com/fix" }),
      ]),
    )
    render(<AdsAttentionCard canManage={false} workspaceId="ws-1" />)
    await settled("ads.attention.showAll")
    act(() => control("ads.attention.showAll")?.click())
    const links = Array.from(container.querySelectorAll("a"))
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://example.com/fix",
    ])
    expect(links[0]?.getAttribute("target")).toBe("_blank")
  })

  test("a single item is listed right away, with nothing to expand", async () => {
    mocks.listAttention.mockResolvedValue(page([item({})]))
    render(<AdsAttentionCard canManage workspaceId="ws-1" />)
    await settled("Red dress")
    expect(control("ads.attention.showAll")).toBeUndefined()
  })

  test("several items are counted by kind in one row until Show all, which then pages through the API cursor", async () => {
    const ad = (index: number) =>
      item({
        id: String(index),
        subject: { level: "ad", key: `a${index}`, name: `Ad ${index}` },
      })
    mocks.listAttention
      .mockResolvedValueOnce(
        page([ad(1), ad(2), item({ id: "acc", kind: "reconnect" })], "next"),
      )
      .mockResolvedValueOnce(page([ad(3)]))
    render(<AdsAttentionCard canManage workspaceId="ws-1" />)
    await settled("ads.attention.showAll")
    const rowTexts = () =>
      Array.from(container.querySelectorAll("li")).map((li) => li.textContent)
    expect(rowTexts()).toEqual([
      "webhooks.adsAttention.kinds.reconnect · 1+",
      "webhooks.adsAttention.kinds.rejected · 2+",
    ])
    expect(container.textContent).not.toContain("Ad 1")
    expect(container.textContent).not.toContain("actions.loadMore")

    act(() => control("ads.attention.showAll")?.click())
    expect(rowTexts()).toHaveLength(3)
    act(() => control("actions.loadMore")?.click())
    await settled("Ad 3")
    expect(mocks.listAttention.mock.calls[1]?.[0]).toMatchObject({
      workspaceId: "ws-1",
      cursor: "next",
    })
    expect(container.textContent).not.toContain("actions.loadMore")

    act(() => control("ads.attention.showLess")?.click())
    expect(rowTexts()).toEqual([
      "webhooks.adsAttention.kinds.reconnect · 1",
      "webhooks.adsAttention.kinds.rejected · 3",
    ])
  })
})

describe("AdsAttentionBanners", () => {
  const byKind = (results: Record<string, AttentionItem[] | Error>) =>
    mocks.listAttention.mockImplementation(({ kind }: { kind: string }) => {
      const result = results[kind] ?? []
      return result instanceof Error
        ? Promise.reject(result)
        : Promise.resolve(page(result))
    })

  test("one banner per account; reconnect cannot be hidden, a billing one can and stays hidden for that episode", async () => {
    byKind({
      reconnect: [item({ id: "r", kind: "reconnect", subject: ACCOUNT })],
      billingWarning: [
        item({
          id: "b",
          kind: "billingWarning",
          adAccountId: "act_2",
          adAccountName: "Shop B",
          subject: { ...ACCOUNT, key: "act_2" },
          reasonCode: "3",
        }),
      ],
    })
    render(
      <AdsAttentionBanners
        reconnectHref="/space/ws-1/ads/connections"
        workspaceId="ws-1"
      />,
    )
    await settled("Meta · Shop B")
    const alerts = container.querySelectorAll('[role="alert"]')
    expect(alerts).toHaveLength(2)
    expect(alerts[0]?.textContent).toContain("Meta · Shop A")
    expect(alerts[0]?.querySelector("button")).toBeNull()
    expect(alerts[1]?.textContent).toContain("ads.attention.reasons.unsettled")

    act(() => control("ads.attention.banner.dismiss")?.click())
    expect(container.textContent).not.toContain("Shop B")
    expect(
      window.localStorage.getItem("chatbotx:ads-attention-dismissed:ws-1"),
    ).toContain("meta:act_2")
  })

  test("one failing kind shows an error but never hides what the others found", async () => {
    byKind({
      reconnect: new Error("boom"),
      accountUnavailable: [
        item({
          kind: "accountUnavailable",
          subject: ACCOUNT,
          reasonCode: "SUSPENDED",
          network: "google",
        }),
      ],
    })
    render(<AdsAttentionBanners reconnectHref={null} workspaceId="ws-1" />)
    await settled("ads.attention.banner.loadFailed")
    expect(container.textContent).toContain("Google · Shop A")
    expect(container.textContent).toContain(
      "ads.attention.reasons.googleSuspended",
    )
  })

  test("nothing while loading or when no account has a problem", async () => {
    byKind({})
    render(<AdsAttentionBanners reconnectHref={null} workspaceId="ws-1" />)
    expect(container.innerHTML).toBe("")
    await vi.waitFor(() => expect(mocks.listAttention).toHaveBeenCalledTimes(4))
    expect(container.innerHTML).toBe("")
  })

  test("past three accounts the rest wait behind Show more", async () => {
    byKind({
      accountUnavailable: ["1", "2", "3", "4"].map((suffix) =>
        item({
          id: suffix,
          kind: "accountUnavailable",
          adAccountId: `act_${suffix}`,
          adAccountName: `Shop ${suffix}`,
          subject: { ...ACCOUNT, key: `act_${suffix}` },
        }),
      ),
    })
    render(<AdsAttentionBanners reconnectHref={null} workspaceId="ws-1" />)
    await settled("Shop 3")
    expect(container.textContent).not.toContain("Shop 4")
    act(() => control('ads.attention.banner.showMore:{"count":1}')?.click())
    await settled("Shop 4")
  })
})
