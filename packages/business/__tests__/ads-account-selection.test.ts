import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  selection: vi.fn(),
  readReportingAccess: vi.fn(),
}))

vi.mock("../src/ads-settings/service", () => ({
  adsSettingsService: { getAdAccountSelection: mocks.selection },
}))
vi.mock("../src/integration-tiktok-ads/service", () => ({
  integrationTiktokAdsService: {
    readReportingAccess: mocks.readReportingAccess,
  },
}))

const { tiktokReportingAccessOf } = await import(
  "../src/ads-analytics/tiktok-reporting-access"
)
const { resolveReportAccountScope } = await import(
  "../src/ads-analytics/report-account-scope"
)
const { isOutsideAccountSelection } = await import(
  "../src/ads-attribution/attributed-ads-rows"
)

const advertisers = [
  { advertiserId: "1", name: "One" },
  { advertiserId: "2", name: "Two" },
]

beforeEach(() => {
  vi.resetAllMocks()
  mocks.readReportingAccess.mockResolvedValue({
    kind: "connected",
    row: { id: "9", advertisers, updatedAt: new Date(0) },
    accessToken: "t",
    appId: "a",
  })
})

describe("tiktokReportingAccessOf", () => {
  test("keeps every advertiser when nothing was chosen", async () => {
    mocks.selection.mockResolvedValue({ meta: null, tiktok: null })

    const result = await tiktokReportingAccessOf("5")

    expect("access" in result && result.access.integration.advertisers).toEqual(
      advertisers,
    )
  })

  test("keeps only the chosen advertisers, so nothing else is read or written", async () => {
    mocks.selection.mockResolvedValue({ meta: null, tiktok: ["2"] })

    const result = await tiktokReportingAccessOf("5")

    expect(
      "access" in result &&
        result.access.integration.advertisers.map((a) => a.advertiserId),
    ).toEqual(["2"])
  })
})

describe("resolveReportAccountScope", () => {
  const sources = (selected: string[] | null) =>
    ({
      accounts: [],
      selectedAccountIds: selected ? new Set(selected) : null,
      accountsComplete: true,
      sources: [],
    }) as never

  test("an account outside the choice is not found, one inside is its own report", async () => {
    expect(
      await resolveReportAccountScope(
        { workspaceId: "1", adAccountId: "act_2" },
        sources(["act_1"]),
      ),
    ).toEqual({ failure: { state: "adAccountNotFound" } })
    expect(
      await resolveReportAccountScope(
        { workspaceId: "1", adAccountId: "act_1" },
        sources(["act_1"]),
      ),
    ).toEqual({ scope: { kind: "account", adAccountId: "act_1" } })
  })

  test("with no choice any explicit account is read as before", async () => {
    expect(
      await resolveReportAccountScope(
        { workspaceId: "1", adAccountId: "act_9" },
        sources(null),
      ),
    ).toEqual({ scope: { kind: "account", adAccountId: "act_9" } })
  })
})

describe("isOutsideAccountSelection", () => {
  const draft = (
    over: Partial<{
      network: string | null
      adAccountId: string | null
      adKey: string | null
      shownCampaignId: string | null
    }>,
  ) => ({
    network: "meta",
    adAccountId: null,
    adKey: "100",
    adSetId: null,
    campaignId: null,
    shownAdSetId: null,
    shownCampaignId: null,
    ...over,
  })
  const read = new Set(["meta"])

  test("a listed ad is in a chosen account", () => {
    expect(
      isOutsideAccountSelection(draft({ adAccountId: "act_1" }), "ad", read),
    ).toBe(false)
  })

  test("an ad the narrowed, fully read network does not list is hidden", () => {
    expect(isOutsideAccountSelection(draft({}), "ad", read)).toBe(true)
  })

  test("an Ad unknown row under a campaign no chosen account owns is hidden", () => {
    expect(
      isOutsideAccountSelection(
        draft({ adKey: null, shownCampaignId: "c1" }),
        "ad",
        read,
      ),
    ).toBe(true)
  })

  test("Ad unknown and networks that did not narrow stay; a narrowed network never widens", () => {
    expect(isOutsideAccountSelection(draft({ adKey: null }), "ad", read)).toBe(
      false,
    )
    expect(
      isOutsideAccountSelection(draft({ network: "google" }), "ad", read),
    ).toBe(false)
    expect(isOutsideAccountSelection(draft({}), "ad", new Set())).toBe(false)
  })
})
