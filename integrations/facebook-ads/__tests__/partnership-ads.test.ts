import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test } from "vitest"
import {
  createPartnershipAdCreative,
  createPartnershipAdSet,
  getAdAccountBusinessId,
  listPartnershipContent,
} from "../src/apis/partnership-ads"
import { DEFAULT_API_VERSION } from "../src/constants"
import { FacebookAdsException } from "../src/exception"

const BASE = `https://graph.facebook.com/${DEFAULT_API_VERSION}`
const ACCESS_TOKEN = "ADS_TOKEN"

describe("getAdAccountBusinessId", () => {
  test("reads the owning business of the ad account", async () => {
    server.use(
      http.get(`${BASE}/act_9`, ({ request }) => {
        expect(new URL(request.url).searchParams.get("fields")).toBe(
          "business{id}",
        )
        return HttpResponse.json({ id: "act_9", business: { id: "b_1" } })
      }),
    )

    expect(await getAdAccountBusinessId(ACCESS_TOKEN, "act_9")).toBe("b_1")
  })

  test("returns null for an ad account no business owns", async () => {
    server.use(
      http.get(`${BASE}/act_9`, () => HttpResponse.json({ id: "act_9" })),
    )

    expect(await getAdAccountBusinessId(ACCESS_TOKEN, "act_9")).toBeNull()
  })
})

describe("listPartnershipContent", () => {
  test("pages Instagram content of the brand and maps the brand's partnership entry", async () => {
    let query: URLSearchParams | undefined
    server.use(
      http.get(
        `${BASE}/b_1/partnership-ads-advertisable-content`,
        ({ request }) => {
          query = new URL(request.url).searchParams
          return HttpResponse.json({
            data: [
              {
                content_id: "m_1",
                permalink: "https://www.instagram.com/p/abc/",
                author: { display_name: "creator", ig_user_id: "c_1" },
                partnership_info: [
                  {
                    tagged_partner: { ig_user_id: "ig_1" },
                    ad_eligibility: "AD_READY",
                    permission_status: "APPROVED",
                  },
                ],
              },
              {
                content_id: "m_2",
                partnership_info: [
                  {
                    tagged_partner: { ig_user_id: "ig_1" },
                    ad_eligibility: "INELIGIBLE",
                    eligibility_errors: [
                      { code: "REEL", message: "No music", severity: "error" },
                    ],
                  },
                ],
              },
            ],
            paging: { cursors: { after: "CUR" }, next: "https://next" },
          })
        },
      ),
    )

    const page = await listPartnershipContent({
      accessToken: ACCESS_TOKEN,
      businessId: "b_1",
      igUserId: "ig_1",
      pageId: "pg_1",
      limit: 25,
      after: "PREV",
    })

    expect(query?.get("ig_user_id")).toBe("ig_1")
    expect(query?.get("fb_page_id")).toBe("pg_1")
    expect(query?.get("platform_types")).toBe('["INSTAGRAM"]')
    expect(query?.get("limit")).toBe("25")
    expect(query?.get("after")).toBe("PREV")
    expect(query?.get("fields")).toContain(
      "partnership_info{tagged_partner{ig_user_id,fb_page_id},ad_eligibility",
    )
    expect(page.nextCursor).toBe("CUR")
    expect(page.items[0]).toMatchObject({
      contentId: "m_1",
      isAdReady: true,
      permissionStatus: "APPROVED",
      author: { displayName: "creator", igUserId: "c_1" },
    })
    expect(page.items[1]).toMatchObject({
      contentId: "m_2",
      isAdReady: false,
      eligibilityErrors: [{ code: "REEL", message: "No music" }],
    })
  })

  test("reads the brand's own entry, whatever its place and case, and none other", async () => {
    server.use(
      http.get(`${BASE}/b_1/partnership-ads-advertisable-content`, () =>
        HttpResponse.json({
          data: [
            {
              // A collab post that also tags another brand: Meta sends lowercase values.
              content_id: "m_collab",
              partnership_info: [
                {
                  tagged_partner: { ig_user_id: "ig_other" },
                  ad_eligibility: "needs_attention",
                  permission_status: "unauthorized",
                },
                {
                  tagged_partner: { ig_user_id: "ig_1" },
                  ad_eligibility: "ad_ready",
                  permission_status: "authorized",
                },
              ],
            },
            {
              content_id: "m_by_page",
              partnership_info: [
                {
                  tagged_partner: { fb_page_id: "pg_1" },
                  ad_eligibility: "ad_ready",
                },
              ],
            },
            {
              // Ready for another brand only: never read as this brand's.
              content_id: "m_not_ours",
              partnership_info: [
                {
                  tagged_partner: { ig_user_id: "ig_other" },
                  ad_eligibility: "ad_ready",
                },
              ],
            },
          ],
        }),
      ),
    )

    const page = await listPartnershipContent({
      accessToken: ACCESS_TOKEN,
      businessId: "b_1",
      igUserId: "ig_1",
      pageId: "pg_1",
      limit: 25,
    })

    expect(page.items.map((item) => [item.contentId, item.isAdReady])).toEqual([
      ["m_collab", true],
      ["m_by_page", true],
      ["m_not_ours", false],
    ])
    expect(page.items[0]?.permissionStatus).toBe("authorized")
  })

  test("matches a partner id Meta sends as a number", async () => {
    server.use(
      http.get(`${BASE}/b_1/partnership-ads-advertisable-content`, () =>
        HttpResponse.json({
          data: [
            {
              content_id: "m_numeric",
              partnership_info: [
                {
                  tagged_partner: { ig_user_id: 1_784_140_000_000 },
                  ad_eligibility: "ad_ready",
                },
              ],
            },
          ],
        }),
      ),
    )

    const page = await listPartnershipContent({
      accessToken: ACCESS_TOKEN,
      businessId: "b_1",
      igUserId: "1784140000000",
      pageId: "pg_1",
      limit: 25,
    })

    expect(page.items[0]?.isAdReady).toBe(true)
  })

  test("looks posts up by id without filters or paging and has no next cursor on the last page", async () => {
    let query: URLSearchParams | undefined
    server.use(
      http.get(
        `${BASE}/b_1/partnership-ads-advertisable-content`,
        ({ request }) => {
          query = new URL(request.url).searchParams
          return HttpResponse.json({
            data: [{ content_id: "m_1" }],
            paging: { cursors: { after: "CUR" } },
          })
        },
      ),
    )

    const page = await listPartnershipContent({
      accessToken: ACCESS_TOKEN,
      businessId: "b_1",
      igUserId: "ig_1",
      pageId: "pg_1",
      limit: 1,
      contentIds: ["m_1"],
    })

    expect(query?.get("content_ids")).toBe('["m_1"]')
    expect(query?.has("platform_types")).toBe(false)
    expect(query?.has("limit")).toBe(false)
    expect(page.nextCursor).toBeNull()
    expect(page.items[0]?.isAdReady).toBe(false)
  })
})

describe("listPartnershipContent — direct lookup by link or code", () => {
  const lookupRequest = {
    accessToken: ACCESS_TOKEN,
    businessId: "b_1",
    igUserId: "ig_1",
    pageId: "pg_1",
    limit: 25,
    after: "PREV",
  }
  const captureQuery = () => {
    const seen: { query?: URLSearchParams } = {}
    server.use(
      http.get(
        `${BASE}/b_1/partnership-ads-advertisable-content`,
        ({ request }) => {
          seen.query = new URL(request.url).searchParams
          return HttpResponse.json({ data: [{ content_id: "m_1" }] })
        },
      ),
    )
    return seen
  }

  test.each([
    ["permalinks", { permalinks: ["https://www.instagram.com/p/a/"] }],
    ["ad_codes", { adCodes: ["CODE1"] }],
  ])("sends only %s, without the search filters or paging", async (param, lookup) => {
    const seen = captureQuery()

    const page = await listPartnershipContent({ ...lookupRequest, ...lookup })

    expect(seen.query?.get(param)).toBe(
      JSON.stringify(Object.values(lookup)[0]),
    )
    for (const other of ["platform_types", "limit", "after"]) {
      expect(seen.query?.has(other)).toBe(false)
    }
    expect(page.items.map((item) => item.contentId)).toEqual(["m_1"])
  })

  test("sends one lookup kind: content_ids first, never two together", async () => {
    const seen = captureQuery()

    await listPartnershipContent({
      ...lookupRequest,
      contentIds: ["m_1"],
      permalinks: ["https://www.instagram.com/p/a/"],
      adCodes: ["CODE1"],
    })

    expect(seen.query?.get("content_ids")).toBe('["m_1"]')
    expect(seen.query?.has("permalinks")).toBe(false)
    expect(seen.query?.has("ad_codes")).toBe(false)
  })
})

describe("listPartnershipContent — defensive parsing", () => {
  const request = {
    accessToken: ACCESS_TOKEN,
    businessId: "b_1",
    igUserId: "ig_1",
    pageId: "pg_1",
    limit: 25,
  }
  const answer = (body: unknown) =>
    server.use(
      http.get(`${BASE}/b_1/partnership-ads-advertisable-content`, () =>
        HttpResponse.json(body as Record<string, unknown>),
      ),
    )

  test("skips an item without a content id and keeps the rest", async () => {
    answer({ data: [{ permalink: "x" }, "oops", { content_id: "m_1" }] })

    const page = await listPartnershipContent(request)

    expect(page.items.map((item) => item.contentId)).toEqual(["m_1"])
  })

  test("reads a field of an unexpected type as absent instead of failing", async () => {
    answer({
      data: [
        {
          content_id: "m_1",
          caption: 5,
          author: "creator",
          partnership_info: { ad_eligibility: "AD_READY" },
        },
      ],
    })

    const [item] = (await listPartnershipContent(request)).items

    expect(item).toMatchObject({
      contentId: "m_1",
      caption: undefined,
      author: undefined,
      isAdReady: false,
      eligibilityErrors: [],
    })
  })

  test("fails on an answer that is not a page instead of reading it as empty", async () => {
    answer({ data: "nope" })

    await expect(listPartnershipContent(request)).rejects.toBeInstanceOf(
      FacebookAdsException,
    )
  })
})

describe("createPartnershipAdSet", () => {
  test("creates a paused engagement ad set without destination or promoted object", async () => {
    let body: Record<string, unknown> = {}
    server.use(
      http.post(`${BASE}/act_9/adsets`, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>
        return HttpResponse.json({ id: "adset_1" })
      }),
    )

    const result = await createPartnershipAdSet({
      accessToken: ACCESS_TOKEN,
      adAccountId: "act_9",
      campaignId: "camp_1",
      name: "Ad",
      dailyBudgetMinorUnits: 2000,
      targeting: {
        geo_locations: { countries: ["US"] },
        targeting_automation: { advantage_audience: 1 },
      },
    })

    expect(result.id).toBe("adset_1")
    expect(body).toMatchObject({
      campaign_id: "camp_1",
      daily_budget: 2000,
      billing_event: "IMPRESSIONS",
      optimization_goal: "POST_ENGAGEMENT",
      // Without it Meta refused the ad as needing a website URL.
      destination_type: "ON_POST",
      status: "PAUSED",
    })
    expect(body).not.toHaveProperty("promoted_object")
  })
})

describe("createPartnershipAdCreative", () => {
  test("boosts the Instagram media with both brand identities", async () => {
    let body: Record<string, unknown> = {}
    server.use(
      http.post(`${BASE}/act_9/adcreatives`, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>
        return HttpResponse.json({ id: "cr_1" })
      }),
    )

    const result = await createPartnershipAdCreative({
      accessToken: ACCESS_TOKEN,
      adAccountId: "act_9",
      name: "Ad",
      pageId: "pg_1",
      instagramId: "ig_1",
      contentId: "m_1",
    })

    expect(result.id).toBe("cr_1")
    expect(body).toMatchObject({
      object_id: "pg_1",
      source_instagram_media_id: "m_1",
      facebook_branded_content: { sponsor_page_id: "pg_1" },
      instagram_branded_content: { sponsor_id: "ig_1" },
      branded_content: { ad_format: 1 },
    })
  })
})
