// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  onReconnect: vi.fn(),
  onSelect: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@tanstack/react-query", () => ({
  useInfiniteQuery: () => mocks.query(),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsCampaignAPI: {
      listPartnershipContent: { infiniteOptions: () => ({}) },
    },
  },
}))

const { PartnershipContentList } = await import(
  "@/features/ads-campaign/components/partnership-content-list"
)

let container: HTMLDivElement
let root: Root

const post = (
  contentId: string,
  isAdReady: boolean,
  permissionStatus?: string,
) => ({
  contentId,
  isAdReady,
  caption: `caption ${contentId}`,
  permalink: `https://www.instagram.com/p/${contentId}/`,
  permissionStatus,
  eligibilityErrors: isAdReady ? [] : [{ message: "Copyrighted music" }],
})

const render = () =>
  act(() => {
    root.render(
      <PartnershipContentList
        adAccountId="act_1"
        integrationId="ig_1"
        isReconnecting={false}
        onReconnect={mocks.onReconnect}
        onSelect={mocks.onSelect}
        selectedContentId="m_1"
        workspaceId="ws_1"
      />,
    )
  })

beforeEach(() => {
  vi.clearAllMocks()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("PartnershipContentList", () => {
  test("shows only a skeleton while loading", () => {
    mocks.query.mockReturnValue({ isPending: true, isError: false })
    render()

    expect(container.textContent).toBe("")
    expect(container.querySelector("[data-slot='skeleton']")).not.toBeNull()
  })

  test("explains how a creator tags the brand when there are no posts", () => {
    mocks.query.mockReturnValue({
      isPending: false,
      isError: false,
      data: { pages: [{ data: [], nextCursor: null }] },
    })
    render()

    expect(container.textContent).toContain(
      "adsCampaign.partnership.emptyTitle",
    )
    expect(container.textContent).toContain("adsCampaign.partnership.emptyHint")
  })

  test("lists posts, marks the selected one and disables posts Meta refuses", () => {
    mocks.query.mockReturnValue({
      isPending: false,
      isError: false,
      hasNextPage: false,
      data: {
        pages: [
          { data: [post("m_1", true), post("m_2", false)], nextCursor: null },
        ],
      },
    })
    render()

    const [ready, refused] = Array.from(container.querySelectorAll("button"))
    expect(ready?.getAttribute("aria-pressed")).toBe("true")
    expect(refused?.disabled).toBe(true)
    act(() => ready?.click())
    expect(mocks.onSelect).toHaveBeenCalledWith("m_1")
  })

  test.each([
    ["PENDING", "pending"],
    ["REVOKED", "revoked"],
    ["unauthorized", "pending"],
    ["check_status", "pending"],
    ["revoked", "revoked"],
    ["DECLINED", "other"],
    [undefined, "other"],
  ])("a %s post shows the translated reason, not Meta's text", (status, reason) => {
    mocks.query.mockReturnValue({
      isPending: false,
      isError: false,
      hasNextPage: false,
      data: {
        pages: [{ data: [post("m_2", false, status)], nextCursor: null }],
      },
    })
    render()

    expect(container.textContent).toContain(
      `adsCampaign.partnership.reasons.${reason}`,
    )
    expect(container.textContent).not.toContain("Copyrighted music")
  })

  test("the link to the post sits beside the selection button, not inside it", () => {
    mocks.query.mockReturnValue({
      isPending: false,
      isError: false,
      hasNextPage: false,
      data: { pages: [{ data: [post("m_1", true)], nextCursor: null }] },
    })
    render()

    expect(container.querySelector("button a")).toBeNull()
    expect(container.querySelector("a")?.getAttribute("href")).toBe(
      "https://www.instagram.com/p/m_1/",
    )
  })

  test.each([
    "adsReconnectRequired",
    "messagingAdsReconnectRequired",
  ])("asks to reconnect on %s", (code) => {
    mocks.query.mockReturnValue({
      isPending: false,
      isError: true,
      error: new ORPCError(code, { status: 409 }),
    })
    render()

    expect(container.textContent).toContain("ads.errors.reconnectRequired")
    const button = container.querySelector("button")
    act(() => button?.click())
    expect(mocks.onReconnect).toHaveBeenCalled()
  })

  test("offers a retry on any other failure", () => {
    const refetch = vi.fn()
    mocks.query.mockReturnValue({
      isPending: false,
      isError: true,
      error: new Error("boom"),
      refetch,
    })
    render()

    expect(container.textContent).toContain(
      "adsCampaign.partnership.loadFailed",
    )
    act(() => container.querySelector("button")?.click())
    expect(refetch).toHaveBeenCalled()
  })
})
