// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  destinations: [] as unknown[],
}))

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
}))
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: {
      available: true,
      series: [
        { key: "inbox-1", points: [{ gain: 5 }] },
        { key: "inbox-2", points: [{ gain: 2 }] },
      ],
    },
    isError: false,
    isFetching: false,
  }),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    postAnalyticsAPIs: {
      privatePostAnalyticsTimeseriesAPI: { queryOptions: () => ({}) },
    },
  },
}))
vi.mock("@/features/inboxes/provider/inbox-hook", () => ({
  useInboxList: () => [
    { channel: "messenger", id: "inbox-1", name: "Page one" },
    { channel: "messenger", id: "inbox-2", name: "Page two" },
  ],
}))
vi.mock("@/features/social-posts/hooks/use-publish-destinations", () => ({
  usePublishDestinations: () => ({
    data: {
      items: [{ destinations: mocks.destinations, provider: "facebook" }],
    },
  }),
}))
vi.mock("@/features/social-accounts/components/provider-avatar", () => ({
  ProviderAvatar: ({ avatar }: { avatar: string | null }) => (
    <i data-src={avatar ?? ""} data-testid="page-avatar" />
  ),
}))
vi.mock("@/features/channel-posts/lib/post-filter-options", () => ({
  getChannelOptionIcon: () => () => <b data-testid="channel-icon" />,
}))
vi.mock("@/features/post-analytics/components/analytics-section", () => ({
  AnalyticsSection: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ChoiceButtons: () => null,
  SectionEmpty: () => null,
  SectionError: () => null,
}))

const { BreakdownCard } = await import(
  "@/features/post-analytics/components/breakdown-card"
)

describe("BreakdownCard page pictures", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("an inbox row shows its page picture when known and the channel icon otherwise", async () => {
    mocks.destinations = [
      {
        avatar: "https://cdn.example/page-one.png",
        inboxId: "inbox-1",
        provider: "facebook",
      },
    ]
    await act(() => {
      root.render(
        <BreakdownCard
          metric={"reach" as never}
          scope={{ channels: [], contentTypes: [], inboxIds: [], topicIds: [] }}
          workspaceId="ws-1"
        />,
      )
    })
    const rows = container.querySelectorAll("li")
    expect(
      rows[0]
        ?.querySelector("[data-testid=page-avatar]")
        ?.getAttribute("data-src"),
    ).toBe("https://cdn.example/page-one.png")
    expect(rows[0]?.querySelector("[data-testid=channel-icon]")).toBeNull()
    expect(rows[1]?.querySelector("[data-testid=page-avatar]")).toBeNull()
    expect(rows[1]?.querySelector("[data-testid=channel-icon]")).not.toBeNull()
  })
})
