// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveAdsPageOrFirst: vi.fn(),
  listInboxIdsOfIntegrations: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`)
  }),
  notFound: vi.fn(() => {
    throw new Error("notFound")
  }),
}))

vi.mock("@chatbotx.io/business", () => ({
  adsAnalyticsService: {
    listInboxIdsOfIntegrations: mocks.listInboxIdsOfIntegrations,
  },
}))

vi.mock("@/features/ads/lib/require-ads-page", () => ({
  resolveAdsPageOrFirst: mocks.resolveAdsPageOrFirst,
}))

vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  notFound: mocks.notFound,
}))

const { default: DashboardAds } = await import(
  "../src/app/space/[workspaceId]/dashboard/ads/page"
)
const { default: DashboardAdsChannel } = await import(
  "../src/app/space/[workspaceId]/dashboard/ads/[channel]/page"
)
const { default: DashboardAdsGoogle } = await import(
  "../src/app/space/[workspaceId]/dashboard/ads/google/page"
)
const { default: AdsAnalytics } = await import(
  "../src/app/space/[workspaceId]/ads/analytics/page"
)
const { default: AdsConnectAccounts } = await import(
  "../src/app/space/[workspaceId]/ads/connect-accounts/page"
)
const { default: MessagingAds } = await import(
  "../src/app/space/[workspaceId]/messaging-ads/page"
)
const { default: MessagingAdsChannel } = await import(
  "../src/app/space/[workspaceId]/messaging-ads/[channel]/page"
)
const { default: LeadAds } = await import(
  "../src/app/space/[workspaceId]/fb-lead-ads/page"
)
const { default: LeadAdsCreate } = await import(
  "../src/app/space/[workspaceId]/fb-lead-ads/create/page"
)
const { default: LeadAdsEdit } = await import(
  "../src/app/space/[workspaceId]/fb-lead-ads/[id]/page"
)

const KNOWN_PREFIX: Record<string, string> = {
  whatsapp: "iw",
  messenger: "im",
  instagram: "ii",
}

const OLD_ADS_ROUTE = /\/dashboard\/ads|\/ads\/(analytics|connect)/

type Query = Record<string, string | string[] | undefined>

/** The URL a stub redirects to (the stubs redirect by throwing). */
async function target(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
  } catch (error) {
    const message = (error as Error).message
    if (message.startsWith("redirect:")) {
      return message.slice("redirect:".length)
    }
    throw error
  }
  throw new Error("did not redirect")
}

const props = <Extra extends Record<string, string>>(
  query: Query = {},
  extra?: Extra,
) => ({
  params: Promise.resolve({ workspaceId: "ws-1", ...extra } as {
    workspaceId: string
  } & Extra),
  searchParams: Promise.resolve(query),
})

beforeEach(() => {
  mocks.redirect.mockClear()
  mocks.notFound.mockClear()
  // Integration `iw-<n>` / `im-<n>` / `ii-<n>` belongs to inbox `<n>`; an id not in the
  // workspace maps to nothing (the real service drops it).
  mocks.resolveAdsPageOrFirst.mockReset().mockResolvedValue(null)
  mocks.listInboxIdsOfIntegrations.mockReset()
  mocks.listInboxIdsOfIntegrations.mockImplementation(
    async (input: { channel: string; integrationIds: string[] }) =>
      input.integrationIds.flatMap((id) => {
        const [prefix, inbox] = id.split("-")
        return prefix === KNOWN_PREFIX[input.channel] && inbox ? [inbox] : []
      }),
  )
})

describe("/ads/analytics and /ads/connect-accounts → Ads Overview", () => {
  test.each([
    ["/ads/analytics", AdsAnalytics],
    ["/ads/connect-accounts", AdsConnectAccounts],
  ] as const)("%s shares the /dashboard/ads redirect", async (_route, Page) => {
    expect(await target(() => Page(props({ channel: "messenger" })))).toBe(
      "/space/ws-1/ads/overview?channel=messenger",
    )
  })
})

describe("/dashboard/ads → Ads Overview", () => {
  const Page = DashboardAds

  test("lands on All channels with no query", async () => {
    expect(await target(() => Page(props()))).toBe("/space/ws-1/ads/overview")
  })

  test("honors a channel from a stale bookmark; the old `all` sentinel and a typo mean All channels", async () => {
    expect(await target(() => Page(props({ channel: "messenger" })))).toBe(
      "/space/ws-1/ads/overview?channel=messenger",
    )
    expect(await target(() => Page(props({ channel: "all" })))).toBe(
      "/space/ws-1/ads/overview",
    )
    expect(await target(() => Page(props({ channel: "bogus" })))).toBe(
      "/space/ws-1/ads/overview",
    )
  })

  test("renames adAccount to adAccountId and keeps the date range, without the unused time zone", async () => {
    const url = await target(() =>
      Page(
        props({
          adAccount: "act_1",
          from: "2026-08-01",
          to: "2026-08-10",
          tz: "Asia/Ho_Chi_Minh",
        }),
      ),
    )

    expect(new URL(url, "https://x").searchParams.toString()).toBe(
      "adAccountId=act_1&from=2026-08-01&to=2026-08-10",
    )
    expect(url.startsWith("/space/ws-1/ads/overview?")).toBe(true)
  })

  test("keeps inboxIds as inboxIds and drops params the Overview does not have", async () => {
    expect(
      await target(() =>
        Page(props({ inboxIds: "1,2", from: "2026-08-01", other: "x" })),
      ),
    ).toBe("/space/ws-1/ads/overview?from=2026-08-01&inboxIds=1%2C2")
  })

  test("`account` (a WhatsApp integration) becomes channel=whatsapp and its inbox", async () => {
    expect(
      await target(() => Page(props({ account: "iw-2", from: "2026-08-01" }))),
    ).toBe(
      "/space/ws-1/ads/overview?from=2026-08-01&channel=whatsapp&inboxIds=2",
    )
    expect(mocks.listInboxIdsOfIntegrations).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      channel: "whatsapp",
      integrationIds: ["iw-2"],
    })
  })

  test("`channelAccount` becomes the inbox of the channel that URL named", async () => {
    expect(
      await target(() =>
        Page(props({ channel: "messenger", channelAccount: "im-5" })),
      ),
    ).toBe("/space/ws-1/ads/overview?channel=messenger&inboxIds=5")
    expect(mocks.listInboxIdsOfIntegrations).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      channel: "messenger",
      integrationIds: ["im-5"],
    })
  })

  test("`channelAccount` with no channel to resolve it against is dropped without a lookup", async () => {
    expect(await target(() => Page(props({ channelAccount: "im-5" })))).toBe(
      "/space/ws-1/ads/overview",
    )
    expect(mocks.listInboxIdsOfIntegrations).not.toHaveBeenCalled()
  })

  test("the old precedence is kept, never merged: inboxIds, else channelAccount, else account", async () => {
    expect(
      await target(() =>
        Page(
          props({
            account: "iw-2",
            channelAccount: "iw-3",
            inboxIds: "2,9",
            channel: "whatsapp",
          }),
        ),
      ),
    ).toBe("/space/ws-1/ads/overview?channel=whatsapp&inboxIds=2%2C9")
    expect(
      await target(() =>
        Page(
          props({
            account: "iw-2",
            channelAccount: "iw-3",
            channel: "whatsapp",
          }),
        ),
      ),
    ).toBe("/space/ws-1/ads/overview?channel=whatsapp&inboxIds=3")
    expect(await target(() => Page(props({ account: "iw-2" })))).toBe(
      "/space/ws-1/ads/overview?channel=whatsapp&inboxIds=2",
    )
  })

  test("`account` never overrides a pinned non-WhatsApp channel", async () => {
    expect(
      await target(() =>
        Page(
          props({
            channel: "messenger",
            account: "iw-2",
            channelAccount: "im-5",
          }),
        ),
      ),
    ).toBe("/space/ws-1/ads/overview?channel=messenger&inboxIds=5")
    expect(
      await target(() =>
        Page(props({ channel: "messenger", account: "iw-2" })),
      ),
    ).toBe("/space/ws-1/ads/overview?channel=messenger")
  })

  test("a member who cannot see the Overview goes to the first visible Ads page, with no lookup or filters", async () => {
    mocks.resolveAdsPageOrFirst.mockResolvedValue("/space/ws-1/ads/conversions")

    expect(
      await target(() =>
        Page(
          props({
            account: "iw-2",
            channelAccount: "iw-3",
            from: "2026-08-01",
          }),
        ),
      ),
    ).toBe("/space/ws-1/ads/conversions")
    expect(mocks.listInboxIdsOfIntegrations).not.toHaveBeenCalled()
  })

  test("a stale `channelAccount` is chosen before `account`: no inbox, no fallback", async () => {
    expect(
      await target(() =>
        DashboardAdsChannel(
          props(
            { channelAccount: "stale", account: "iw-2" },
            { channel: "whatsapp" },
          ),
        ),
      ),
    ).toBe("/space/ws-1/ads/overview?channel=whatsapp")
    expect(mocks.listInboxIdsOfIntegrations).toHaveBeenCalledTimes(1)
    expect(mocks.listInboxIdsOfIntegrations).toHaveBeenCalledWith(
      expect.objectContaining({ integrationIds: ["stale"] }),
    )
  })

  test("a caller who cannot open the Overview gets the guard's answer with no lookup", async () => {
    mocks.resolveAdsPageOrFirst.mockRejectedValue(new Error("notFound"))

    await expect(
      Page(
        props({ account: "iw-2", channelAccount: "iw-3", channel: "whatsapp" }),
      ),
    ).rejects.toThrow("notFound")
    expect(mocks.listInboxIdsOfIntegrations).not.toHaveBeenCalled()
    expect(mocks.redirect).not.toHaveBeenCalled()
  })

  test("an integration id that is not in the workspace is dropped and the redirect still works", async () => {
    expect(
      await target(() =>
        Page(
          props({
            account: "other-7",
            channelAccount: "nope",
            from: "2026-08-01",
          }),
        ),
      ),
    ).toBe("/space/ws-1/ads/overview?from=2026-08-01")
    expect(
      await target(() =>
        Page(props({ channel: "instagram", account: "unknown" })),
      ),
    ).toBe("/space/ws-1/ads/overview?channel=instagram")
  })

  test("the shared Channel selection becomes `channel` only when it names exactly one ads channel", async () => {
    expect(await target(() => Page(props({ channels: "messenger" })))).toBe(
      "/space/ws-1/ads/overview?channel=messenger",
    )
    expect(
      await target(() => Page(props({ channels: "messenger,whatsapp" }))),
    ).toBe("/space/ws-1/ads/overview")
    expect(await target(() => Page(props({ channels: "telegram" })))).toBe(
      "/space/ws-1/ads/overview",
    )
  })

  test("an explicit `channel` wins over the shared selection", async () => {
    expect(
      await target(() =>
        Page(props({ channel: "instagram", channels: "messenger" })),
      ),
    ).toBe("/space/ws-1/ads/overview?channel=instagram")
  })

  test("never redirects back into /dashboard/ads or /ads (no loop)", async () => {
    const url = await target(() => Page(props({ adAccount: "act_1" })))

    expect(url).not.toMatch(OLD_ADS_ROUTE)
    expect(url.startsWith("/space/ws-1/ads/overview")).toBe(true)
  })
})

describe("/dashboard/ads/[channel] → Ads Overview", () => {
  test("the segment becomes the channel filter", async () => {
    expect(
      await target(() =>
        DashboardAdsChannel(
          props({ adAccount: "act_9" }, { channel: "instagram" }),
        ),
      ),
    ).toBe("/space/ws-1/ads/overview?adAccountId=act_9&channel=instagram")
  })

  test("`channelAccount` is resolved against the segment's channel", async () => {
    expect(
      await target(() =>
        DashboardAdsChannel(
          props({ channelAccount: "ii-4" }, { channel: "instagram" }),
        ),
      ),
    ).toBe("/space/ws-1/ads/overview?channel=instagram&inboxIds=4")
  })

  test("a messenger segment with `account` and `channelAccount` stays Messenger with channelAccount's inbox", async () => {
    expect(
      await target(() =>
        DashboardAdsChannel(
          props(
            { account: "iw-2", channelAccount: "im-5" },
            { channel: "messenger" },
          ),
        ),
      ),
    ).toBe("/space/ws-1/ads/overview?channel=messenger&inboxIds=5")
  })

  test("the segment wins over a ?channel= in the query", async () => {
    expect(
      await target(() =>
        DashboardAdsChannel(
          props({ channel: "messenger" }, { channel: "whatsapp" }),
        ),
      ),
    ).toBe("/space/ws-1/ads/overview?channel=whatsapp")
  })

  test("a segment that is not an ads-eligible channel stays a 404", async () => {
    await expect(
      DashboardAdsChannel(props({}, { channel: "google" })),
    ).rejects.toThrow("notFound")
    expect(mocks.redirect).not.toHaveBeenCalled()
  })
})

describe("/dashboard/ads/google → Ads Conversions", () => {
  test("keeps the statistics params and drops the rest", async () => {
    expect(
      await target(() =>
        DashboardAdsGoogle(
          props({
            from: "2026-09-01",
            to: "2026-09-07",
            tz: "UTC",
            channel: "whatsapp",
            action: "111",
            inboxIds: "1",
          }),
        ),
      ),
    ).toBe(
      "/space/ws-1/ads/conversions?from=2026-09-01&to=2026-09-07&tz=UTC&channel=whatsapp&action=111",
    )
  })

  test("the Analytics Channel filter becomes `channel` when it names one Google channel", async () => {
    expect(
      await target(() => DashboardAdsGoogle(props({ channels: "messenger" }))),
    ).toBe("/space/ws-1/ads/conversions?channel=messenger")
  })

  test.each([
    ["several channels", { channels: "whatsapp,messenger" }],
    ["a channel Google has no conversions for", { channels: "telegram" }],
  ])("%s leave the statistics on every channel", async (_label, query) => {
    expect(await target(() => DashboardAdsGoogle(props(query)))).toBe(
      "/space/ws-1/ads/conversions",
    )
  })

  test("an explicit `channel` wins over the shared selection", async () => {
    expect(
      await target(() =>
        DashboardAdsGoogle(props({ channel: "zalo", channels: "messenger" })),
      ),
    ).toBe("/space/ws-1/ads/conversions?channel=zalo")
  })
})

describe("/messaging-ads → Click to Message Ads", () => {
  test("lands on the page with no query", async () => {
    expect(await target(() => MessagingAds(props()))).toBe(
      "/space/ws-1/ads/click-to-message",
    )
  })

  test("keeps ?channel= and every other param", async () => {
    expect(
      await target(() =>
        MessagingAds(props({ channel: "messenger", integration: "im-1" })),
      ),
    ).toBe(
      "/space/ws-1/ads/click-to-message?channel=messenger&integration=im-1",
    )
  })
})

describe("/messaging-ads/[channel] → Click to Message Ads", () => {
  test("the segment becomes the channel query and the other params are kept", async () => {
    expect(
      await target(() =>
        MessagingAdsChannel(
          props(
            { integration: "ii-3", connect_error: "expired" },
            { channel: "instagram" },
          ),
        ),
      ),
    ).toBe(
      "/space/ws-1/ads/click-to-message?integration=ii-3&connect_error=expired&channel=instagram",
    )
  })

  test("a segment that is not an ads-eligible channel stays a 404", async () => {
    await expect(
      MessagingAdsChannel(props({}, { channel: "tiktok" })),
    ).rejects.toThrow("notFound")
    expect(mocks.redirect).not.toHaveBeenCalled()
  })
})

describe("/fb-lead-ads → Ads Leads", () => {
  test("the list, the create form and an automation keep their query", async () => {
    expect(await target(() => LeadAds(props({ page: "2", q: "a b" })))).toBe(
      "/space/ws-1/ads/leads?page=2&q=a+b",
    )
    expect(await target(() => LeadAdsCreate(props()))).toBe(
      "/space/ws-1/ads/leads/create",
    )
    expect(
      await target(() => LeadAdsEdit(props({ tab: "x" }, { id: "42" }))),
    ).toBe("/space/ws-1/ads/leads/42?tab=x")
  })
})
