// @vitest-environment node

import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  requireAdsPage: vi.fn(async () => ({ isSuperAdmin: true })),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND")
  }),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT ${url}`)
  }),
  listRows: vi.fn(),
  list: vi.fn(() => null),
  detail: vi.fn(() => null),
  empty: vi.fn(() => null),
}))

vi.mock("@/features/ads/components/ads-attention-banners", () => ({
  AdsAttentionBanners: () => null,
}))
vi.mock("@/features/ads/lib/require-ads-page", () => ({
  requireAdsPage: mocks.requireAdsPage,
}))
vi.mock("@/features/ads/components/ads-page-header", () => ({
  AdsPageHeader: ({ title }: { title: string }) => title,
}))
vi.mock("next/navigation", () => ({
  notFound: mocks.notFound,
  redirect: mocks.redirect,
}))
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))
vi.mock("@chatbotx.io/business", () => ({
  adsAnalyticsService: { listMessagingAdsIntegrations: mocks.listRows },
}))
vi.mock("@/features/ads-campaign/components/messaging-ads-list", () => ({
  MessagingAdsList: mocks.list,
}))
vi.mock("@/features/ads-campaign/components/messaging-ads-detail", () => ({
  MessagingAdsDetail: mocks.detail,
}))
vi.mock("@/features/ads-campaign/components/messaging-ads-empty-state", () => ({
  MessagingAdsEmptyState: mocks.empty,
}))
vi.mock("@/features/ads-connect/components/ads-connect-error-alert", () => ({
  AdsConnectErrorAlert: () => "error-alert",
}))

const { default: ClickToMessagePage } = await import(
  "../src/app/space/[workspaceId]/ads/(section)/click-to-message/page"
)

const row = (channel: string, integrationId: string, status = "connected") => ({
  channel,
  integrationId,
  inboxId: `inbox-${integrationId}`,
  label: `Account ${integrationId}`,
  status,
})
const ROWS = [
  row("whatsapp", "1"),
  row("messenger", "1", "notConnected"),
  row("instagram", "3", "unsupported"),
]

const open = async (searchParams: Record<string, string> = {}) =>
  renderToStaticMarkup(
    await ClickToMessagePage({
      params: Promise.resolve({ workspaceId: "1" }),
      searchParams: Promise.resolve(searchParams),
    }),
  )

describe("Click to Message Ads page", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAdsPage.mockResolvedValue({ isSuperAdmin: true })
    mocks.listRows.mockResolvedValue(ROWS)
  })

  test("applies the Ads page rule before any query runs, and propagates a denial", async () => {
    mocks.requireAdsPage.mockRejectedValue(new Error("NEXT_NOT_FOUND"))

    await expect(open()).rejects.toThrow("NEXT_NOT_FOUND")

    expect(mocks.requireAdsPage).toHaveBeenCalledWith("1", "click-to-message")
    expect(mocks.listRows).not.toHaveBeenCalled()
  })

  test("without ?integration= it lists every account, whatever ?channel= says", async () => {
    await open()
    await open({ channel: "messenger" })

    expect(mocks.listRows).toHaveBeenCalledWith({ workspaceId: "1" })
    expect(mocks.list).toHaveBeenCalledTimes(2)
    expect(mocks.list).toHaveBeenCalledWith(
      { isSuperAdmin: true, rows: ROWS, workspaceId: "1" },
      undefined,
    )
    expect(mocks.detail).not.toHaveBeenCalled()
  })

  test("?channel= and ?integration= open that account's detail", async () => {
    await open({ channel: "messenger", integration: "1" })

    expect(mocks.detail).toHaveBeenCalledWith(
      { row: ROWS[1], workspaceId: "1" },
      undefined,
    )
    expect(mocks.list).not.toHaveBeenCalled()
  })

  test("an id that exists on another channel opens that channel's account, never the other one", async () => {
    await open({ channel: "whatsapp", integration: "1" })

    expect(mocks.detail).toHaveBeenCalledWith(
      { row: ROWS[0], workspaceId: "1" },
      undefined,
    )
  })

  test("an integration with no channel in the URL is read as a WhatsApp one", async () => {
    await open({ integration: "1" })

    expect(mocks.detail).toHaveBeenCalledWith(
      { row: ROWS[0], workspaceId: "1" },
      undefined,
    )
  })

  test.each([
    ["an unknown id", { channel: "whatsapp", integration: "zzz" }],
    ["another workspace's id", { channel: "messenger", integration: "999" }],
    [
      "an Instagram account that cannot run ads",
      { channel: "instagram", integration: "3" },
    ],
  ])("%s goes back to the list", async (_label, params) => {
    await expect(open(params)).rejects.toThrow(
      "REDIRECT /space/1/ads/click-to-message",
    )

    expect(mocks.detail).not.toHaveBeenCalled()
  })

  test("the redirect to the list keeps the channel and the connect error, and drops the rest", async () => {
    await expect(
      open({
        channel: "messenger",
        integration: "zzz",
        connect_error: "provider_unavailable",
        q: "x",
      }),
    ).rejects.toThrow(
      "REDIRECT /space/1/ads/click-to-message?channel=messenger&connect_error=provider_unavailable",
    )
  })

  test("a workspace with no account at all shows the one empty state", async () => {
    mocks.listRows.mockResolvedValue([])

    await open()

    expect(mocks.empty).toHaveBeenCalledWith(
      { isSuperAdmin: true, workspaceId: "1" },
      undefined,
    )
    expect(mocks.list).not.toHaveBeenCalled()
  })

  test("the connect error alert is shown on the list and on the detail", async () => {
    expect(await open()).toContain("error-alert")
    expect(await open({ channel: "whatsapp", integration: "1" })).toContain(
      "error-alert",
    )
  })
})
