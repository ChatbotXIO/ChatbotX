import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  createFakeGateway,
  INBOX_ID,
  metaFailure,
  TARGET,
  unknownOutcome,
  WORKSPACE_ID,
} from "./helpers/meta-business-agent"
import {
  createRedisModule,
  createRedisState,
  resetRedisState,
} from "./helpers/meta-business-agent-redis"

const mocks = vi.hoisted(() => ({
  findInbox: vi.fn(),
  findIntegration: vi.fn(),
  checkSsrfSafety: vi.fn(),
}))
const redis = createRedisState()

vi.mock("@chatbotx.io/redis", () => createRedisModule(redis))
vi.mock("../src/inbox/service", () => ({
  inboxService: { find: mocks.findInbox },
}))
vi.mock("../src/integration-whatsapp/service", () => ({
  integrationWhatsappService: {
    findByInboxIdForWorkspaceOrNull: mocks.findIntegration,
  },
}))
vi.mock("../src/external-agent-connector/service", () => ({
  externalAgentConnectorService: {
    getByInbox: vi.fn(),
    isCleanupOverdue: vi.fn(),
  },
}))
vi.mock("../src/webshop/service", () => ({ webshopService: {} }))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueExternalAgentConnectorCleanup: vi.fn(),
}))
vi.mock("../src/platform/settings", () => ({}))
vi.mock("../src/net/ssrf-guard", () => ({
  checkSsrfSafety: mocks.checkSsrfSafety,
}))
vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  temporaryFileRepository: {},
  workspaceRepository: {},
}))
vi.mock("@chatbotx.io/filesystem", () => ({ uploader: {} }))

const { metaBusinessAgentService } = await import(
  "../src/meta-business-agent/service"
)

const gateway = createFakeGateway()
const request = { workspaceId: WORKSPACE_ID, inboxId: INBOX_ID, gateway }

const site = (overrides: Record<string, unknown> = {}) => ({
  id: "site-1",
  url: "https://shop.example.com",
  crawl_status: "pending",
  included_sub_domains: [],
  included_url_patterns: [],
  excluded_sub_domains: [],
  excluded_url_patterns: [],
  single_urls: [],
  ...overrides,
})

const wholeSite = {
  crawl: "wholeSite" as const,
  url: "https://shop.example.com",
}

beforeEach(() => {
  vi.resetAllMocks()
  resetRedisState(redis)
  for (const fn of Object.values(gateway)) {
    fn.mockReset()
  }
  mocks.findInbox.mockResolvedValue({ id: INBOX_ID, channel: "whatsapp" })
  mocks.findIntegration.mockResolvedValue({
    id: TARGET.integrationId,
    phoneNumberId: TARGET.entityId,
    wabaId: TARGET.accountId,
    businessId: "",
    auth: { tokens: { accessToken: TARGET.accessToken } },
  })
  mocks.checkSsrfSafety.mockResolvedValue({
    unsafe: false,
    resolvedIps: ["1.1.1.1"],
  })
})

const CRAWL_STARTED_SECONDS = 1_764_000_000
const HOUR_MS = 60 * 60 * 1000

describe("website status labels", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(CRAWL_STARTED_SECONDS * 1000 + 5 * 60 * 1000)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  test.each([
    ["not_started", "waitingToStart"],
    ["pending", "reading"],
    ["in_progress", "reading"],
    ["completed", "ready"],
    ["completed_no_data", "readyNoData"],
    ["failed", "failed"],
    ["brand_new_status", "unknown"],
  ])("%s is %s", async (crawlStatus, status) => {
    gateway.listWebsites.mockResolvedValue([
      site({
        crawl_status: crawlStatus,
        crawl_error: "x",
        pages_crawled: 4,
        last_crawled_at: CRAWL_STARTED_SECONDS,
      }) as never,
    ])

    const [website] = await metaBusinessAgentService.listWebsites(request)

    expect(website).toMatchObject({
      id: "site-1",
      status,
      crawl: "wholeSite",
      crawlError: "x",
      pagesCrawled: 4,
      lastCrawledAt: new Date(1_764_000_000_000),
    })
  })

  test.each([
    [
      "in_progress past an hour since its last crawl",
      "in_progress",
      2,
      1,
      "stillReading",
    ],
    [
      "in_progress past an hour with no crawl yet",
      "in_progress",
      1,
      null,
      "stillReading",
    ],
    ["in_progress within the hour", "in_progress", 0, 0, "reading"],
    ["pending past an hour: an edit restarted it", "pending", 1, 1, "reading"],
    ["in_progress with no timestamps", "in_progress", null, null, "reading"],
  ])("%s", async (_case, crawlStatus, createdHoursAgo, crawledHoursAgo, status) => {
    const secondsAgo = (hours: number | null) =>
      hours === null
        ? null
        : Math.floor((Date.now() - hours * HOUR_MS - 1000) / 1000)
    gateway.listWebsites.mockResolvedValue([
      site({
        crawl_status: crawlStatus,
        created_at: secondsAgo(createdHoursAgo),
        last_crawled_at: secondsAgo(crawledHoursAgo),
      }) as never,
    ])

    const [website] = await metaBusinessAgentService.listWebsites(request)

    expect(website?.status).toBe(status)
  })

  test("a site with single URLs is an only-these-URLs crawl", async () => {
    gateway.listWebsites.mockResolvedValue([
      site({ single_urls: ["https://shop.example.com/a"] }) as never,
    ])

    const [website] = await metaBusinessAgentService.listWebsites(request)

    expect(website).toMatchObject({
      crawl: "onlyTheseUrls",
      urls: ["https://shop.example.com/a"],
    })
  })
})

describe("URL checks", () => {
  test.each([
    ["http", "http://shop.example.com"],
    ["credentials in the URL", "https://user:pass@shop.example.com"],
    ["a malformed address", "not a url"],
  ])("%s is refused before Meta is asked", async (_name, url) => {
    await expect(
      metaBusinessAgentService.addWebsite(request, { crawl: "wholeSite", url }),
    ).rejects.toMatchObject({ code: "validation", field: "url" })

    expect(gateway.listWebsites).not.toHaveBeenCalled()
  })

  test("a host that is not public after DNS is refused", async () => {
    mocks.checkSsrfSafety.mockResolvedValue({ unsafe: true })

    await expect(
      metaBusinessAgentService.addWebsite(request, wholeSite),
    ).rejects.toMatchObject({ code: "validation" })
  })

  test("every entry of the URL list is checked, and at least one is needed", async () => {
    await expect(
      metaBusinessAgentService.addWebsite(request, {
        crawl: "onlyTheseUrls",
        url: "https://shop.example.com",
        urls: ["https://shop.example.com/a", "http://shop.example.com/b"],
      }),
    ).rejects.toMatchObject({ field: "urls" })
    await expect(
      metaBusinessAgentService.addWebsite(request, {
        crawl: "onlyTheseUrls",
        url: "https://shop.example.com",
        urls: [],
      }),
    ).rejects.toMatchObject({ field: "urls" })
  })
})

describe("addWebsite", () => {
  test("sends every field, with single URLs cleared for a whole-site crawl", async () => {
    gateway.listWebsites.mockResolvedValue([])
    gateway.createWebsite.mockResolvedValue(site() as never)

    await metaBusinessAgentService.addWebsite(request, {
      ...wholeSite,
      excludeUrlPatterns: ["/cart"],
    })

    expect(gateway.createWebsite).toHaveBeenCalledWith(TARGET, {
      url: "https://shop.example.com",
      included_sub_domains: [],
      included_url_patterns: [],
      excluded_sub_domains: [],
      excluded_url_patterns: ["/cart"],
      single_urls: [],
    })
    expect(redis.invalidateCacheByTags).toHaveBeenCalled()
  })

  test("an only-these-URLs crawl sends the URLs and empty scope lists", async () => {
    gateway.listWebsites.mockResolvedValue([])
    gateway.createWebsite.mockResolvedValue(site() as never)

    await metaBusinessAgentService.addWebsite(request, {
      crawl: "onlyTheseUrls",
      url: "https://shop.example.com",
      urls: ["https://shop.example.com/a"],
    })

    expect(gateway.createWebsite).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({
        included_url_patterns: [],
        single_urls: ["https://shop.example.com/a"],
      }),
    )
  })

  test("a list of pages keeps its crawl filters: Meta stores both together", async () => {
    gateway.listWebsites.mockResolvedValue([])
    gateway.createWebsite.mockResolvedValue(site() as never)

    await metaBusinessAgentService.addWebsite(request, {
      crawl: "onlyTheseUrls",
      url: "https://shop.example.com",
      urls: ["https://shop.example.com/a"],
      excludeUrlPatterns: ["/private"],
    })

    expect(gateway.createWebsite).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({
        excluded_url_patterns: ["/private"],
        single_urls: ["https://shop.example.com/a"],
      }),
    )
  })

  test("Meta's trailing slash still matches the submitted address: no second copy", async () => {
    gateway.listWebsites.mockResolvedValue([
      site({ url: "https://shop.example.com/" }),
    ] as never)

    await expect(
      metaBusinessAgentService.addWebsite(request, wholeSite),
    ).resolves.toMatchObject({ id: "site-1" })

    expect(gateway.createWebsite).not.toHaveBeenCalled()
  })

  test("a website that already has every submitted field is the result: a retry never posts again", async () => {
    gateway.listWebsites.mockResolvedValue([site()] as never)

    await expect(
      metaBusinessAgentService.addWebsite(request, wholeSite),
    ).resolves.toMatchObject({
      id: "site-1",
    })

    expect(gateway.createWebsite).not.toHaveBeenCalled()
  })

  test("an unknown outcome is settled by listing, never re-sent; no match means it was not applied", async () => {
    gateway.listWebsites
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([site({ id: "site-2" })] as never)
    gateway.createWebsite.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.addWebsite(request, wholeSite),
    ).resolves.toMatchObject({
      id: "site-2",
    })
    expect(gateway.createWebsite).toHaveBeenCalledTimes(1)

    gateway.listWebsites.mockReset().mockResolvedValue([])
    await expect(
      metaBusinessAgentService.addWebsite(request, wholeSite),
    ).rejects.toMatchObject({ code: "metaBusinessAgentUnavailable" })
  })

  test("a rejected URL is Meta's content rejection", async () => {
    gateway.listWebsites.mockResolvedValue([])
    gateway.createWebsite.mockRejectedValue(
      metaFailure("invalidRequest", { detail: "bad url" }),
    )

    await expect(
      metaBusinessAgentService.addWebsite(request, wholeSite),
    ).rejects.toMatchObject({ code: "metaBusinessAgentContentRejected" })
  })
})

describe("updateWebsite", () => {
  test("sends the whole body, switching to a whole-site crawl clears the single URLs", async () => {
    gateway.listWebsites.mockResolvedValue([
      site({ single_urls: ["https://shop.example.com/a"] }),
    ] as never)
    gateway.updateWebsite.mockResolvedValue(site() as never)

    await metaBusinessAgentService.updateWebsite(request, "site-1", wholeSite)

    expect(gateway.updateWebsite).toHaveBeenCalledWith(TARGET, "site-1", {
      url: "https://shop.example.com",
      included_sub_domains: [],
      included_url_patterns: [],
      excluded_sub_domains: [],
      excluded_url_patterns: [],
      single_urls: [],
    })
  })

  test("an unknown website is not found and nothing is sent", async () => {
    gateway.listWebsites.mockResolvedValue([])

    await expect(
      metaBusinessAgentService.updateWebsite(request, "gone", wholeSite),
    ).rejects.toMatchObject({ code: "notFound" })

    expect(gateway.updateWebsite).not.toHaveBeenCalled()
  })

  test("an unknown outcome is settled against the same website only", async () => {
    gateway.listWebsites.mockResolvedValue([site()] as never)
    gateway.updateWebsite.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.updateWebsite(request, "site-1", wholeSite),
    ).resolves.toMatchObject({ id: "site-1" })
    expect(gateway.updateWebsite).toHaveBeenCalledTimes(1)
  })
})

describe("removeWebsite", () => {
  test("a 404 means it is gone", async () => {
    gateway.deleteWebsite.mockRejectedValue(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )

    await expect(
      metaBusinessAgentService.removeWebsite(request, "site-1"),
    ).resolves.toBeUndefined()
  })

  test("a 500 (Meta's answer to a second delete) is settled by listing: gone is success", async () => {
    gateway.deleteWebsite.mockRejectedValue(unknownOutcome())
    gateway.listWebsites.mockResolvedValue([])

    await expect(
      metaBusinessAgentService.removeWebsite(request, "site-1"),
    ).resolves.toBeUndefined()
  })

  test("a 500 with the website still listed was not applied: the caller may retry", async () => {
    gateway.deleteWebsite.mockRejectedValue(unknownOutcome())
    gateway.listWebsites.mockResolvedValue([site()] as never)

    await expect(
      metaBusinessAgentService.removeWebsite(request, "site-1"),
    ).rejects.toMatchObject({ code: "metaBusinessAgentUnavailable" })
  })

  test("a 500 whose list fails too is an unknown outcome", async () => {
    gateway.deleteWebsite.mockRejectedValue(unknownOutcome())
    gateway.listWebsites.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.removeWebsite(request, "site-1"),
    ).rejects.toMatchObject({ code: "metaBusinessAgentOutcomeUnknown" })
  })

  test("a definitive refusal leaves as its own error", async () => {
    gateway.deleteWebsite.mockRejectedValue(
      metaFailure("noAccess", { httpStatusCode: 403 }),
    )

    await expect(
      metaBusinessAgentService.removeWebsite(request, "site-1"),
    ).rejects.toMatchObject({ code: "metaBusinessAgentNoAccess" })
    expect(gateway.listWebsites).not.toHaveBeenCalled()
  })
})
