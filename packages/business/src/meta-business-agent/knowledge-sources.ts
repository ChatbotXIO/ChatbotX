import type {
  Website as MetaWebsite,
  WebsiteInput as MetaWebsiteInput,
  WebsiteCrawlStatus,
} from "@chatbotx.io/integration-meta-business-agent"
import { validationException } from "../errors"
import { WEBSITE_SLOW_READING_MS, type WEBSITE_STATUSES } from "./constants"
import { findOrThrow, writeKnowledge } from "./knowledge"
import {
  deleteConfirmed,
  findExistingCreate,
  writeOnce,
} from "./knowledge-write"
import {
  callMeta,
  type MetaBusinessAgentRequest,
  requireTarget,
} from "./runtime"
import { SECONDS_TO_MS } from "./schema"
import { assertAllowedUrl } from "./url-policy"

// ------------------------------------------------------------------ Websites

/** Meta keeps these with either crawl (a list of pages included). */
type CrawlFilters = {
  includeSubdomains?: string[]
  includeUrlPatterns?: string[]
  excludeSubdomains?: string[]
  excludeUrlPatterns?: string[]
}
export type WholeSiteWebsiteInput = CrawlFilters & {
  crawl: "wholeSite"
  url: string
}
export type OnlyTheseUrlsWebsiteInput = CrawlFilters & {
  crawl: "onlyTheseUrls"
  url: string
  urls: string[]
}
export type WebsiteInput = WholeSiteWebsiteInput | OnlyTheseUrlsWebsiteInput

export type WebsiteStatus = (typeof WEBSITE_STATUSES)[number]

const WEBSITE_STATUS_BY_CRAWL: Record<WebsiteCrawlStatus, WebsiteStatus> = {
  not_started: "waitingToStart",
  pending: "reading",
  in_progress: "reading",
  completed: "ready",
  completed_no_data: "readyNoData",
  failed: "failed",
}

export type Website = {
  id: string
  url: string
  crawl: WebsiteInput["crawl"]
  status: WebsiteStatus
  crawlError: string | null
  pagesCrawled: number | null
  lastCrawledAt: Date | null
  includeSubdomains: string[]
  includeUrlPatterns: string[]
  excludeSubdomains: string[]
  excludeUrlPatterns: string[]
  urls: string[]
}

const isCrawlStatus = (value: string): value is WebsiteCrawlStatus =>
  value in WEBSITE_STATUS_BY_CRAWL

/**
 * An `in_progress` crawl that started more than `WEBSITE_SLOW_READING_MS` ago
 * becomes `stillReading`. Only `in_progress` counts: saving an edit puts the site
 * back to `pending` while `created_at` stays old, and Meta sets `last_crawled_at`
 * when a crawl starts, so the newer of the two is the start of this crawl.
 */
const toWebsiteStatus = (meta: MetaWebsite, now: Date): WebsiteStatus => {
  const crawlStatus = meta.crawl_status ?? ""
  if (!isCrawlStatus(crawlStatus)) {
    return "unknown"
  }
  const startedAtSeconds = Math.max(
    meta.created_at ?? 0,
    meta.last_crawled_at ?? 0,
  )
  const isSlow =
    crawlStatus === "in_progress" &&
    startedAtSeconds > 0 &&
    now.getTime() - startedAtSeconds * SECONDS_TO_MS > WEBSITE_SLOW_READING_MS
  return isSlow ? "stillReading" : WEBSITE_STATUS_BY_CRAWL[crawlStatus]
}

export const toWebsite = (meta: MetaWebsite, now: Date): Website => {
  const urls = meta.single_urls ?? []
  return {
    id: meta.id,
    url: meta.url,
    crawl: urls.length > 0 ? "onlyTheseUrls" : "wholeSite",
    status: toWebsiteStatus(meta, now),
    crawlError: meta.crawl_error ?? null,
    pagesCrawled: meta.pages_crawled ?? null,
    lastCrawledAt: meta.last_crawled_at
      ? new Date(meta.last_crawled_at * SECONDS_TO_MS)
      : null,
    includeSubdomains: meta.included_sub_domains ?? [],
    includeUrlPatterns: meta.included_url_patterns ?? [],
    excludeSubdomains: meta.excluded_sub_domains ?? [],
    excludeUrlPatterns: meta.excluded_url_patterns ?? [],
    urls,
  }
}

/**
 * Every field is sent on every create and update: Meta's PUT omission behaviour
 * is unverified, and switching to a whole-site crawl must clear `single_urls`.
 */
const toMetaWebsiteInput = (input: WebsiteInput): MetaWebsiteInput => ({
  url: input.url,
  included_sub_domains: input.includeSubdomains ?? [],
  included_url_patterns: input.includeUrlPatterns ?? [],
  excluded_sub_domains: input.excludeSubdomains ?? [],
  excluded_url_patterns: input.excludeUrlPatterns ?? [],
  single_urls: input.crawl === "onlyTheseUrls" ? input.urls : [],
})

/** Meta stores `https://example.com` as `https://example.com/`: addresses compare in URL form. */
const toComparableUrl = (value: string): string => {
  try {
    return new URL(value).href
  } catch {
    return value
  }
}

const sameList = (
  actual: string[] | null | undefined,
  expected: string[] | undefined,
): boolean => {
  const left = [...(actual ?? [])].sort()
  const right = [...(expected ?? [])].sort()
  return left.length === right.length && left.every((v, i) => v === right[i])
}

const sameUrls = (
  actual: string[] | null | undefined,
  expected: string[] | undefined,
): boolean =>
  sameList(actual?.map(toComparableUrl), expected?.map(toComparableUrl))

const hasSubmittedContent = (website: MetaWebsite, sent: MetaWebsiteInput) =>
  toComparableUrl(website.url) === toComparableUrl(sent.url) &&
  sameList(website.included_sub_domains, sent.included_sub_domains) &&
  sameList(website.included_url_patterns, sent.included_url_patterns) &&
  sameList(website.excluded_sub_domains, sent.excluded_sub_domains) &&
  sameList(website.excluded_url_patterns, sent.excluded_url_patterns) &&
  sameUrls(website.single_urls, sent.single_urls)

const assertWebsiteUrls = async (input: WebsiteInput): Promise<void> => {
  await assertAllowedUrl("url", input.url)
  if (input.crawl === "onlyTheseUrls") {
    if (input.urls.length === 0) {
      throw validationException("urls", "Add at least one page address")
    }
    for (const url of input.urls) {
      await assertAllowedUrl("urls", url)
    }
  }
}

const listWebsites = async (
  request: MetaBusinessAgentRequest,
): Promise<Website[]> => {
  const target = await requireTarget(request)
  return await callMeta("read", async () =>
    (await request.gateway.listWebsites(target)).map((website) =>
      toWebsite(website, new Date()),
    ),
  )
}

/** Retry-safe like a FAQ create: a website that already carries every submitted field is the result. */
const addWebsite = async (
  request: MetaBusinessAgentRequest,
  input: WebsiteInput,
): Promise<Website> => {
  await assertWebsiteUrls(input)
  const sent = toMetaWebsiteInput(input)
  const isSubmitted = (website: MetaWebsite) =>
    hasSubmittedContent(website, sent)
  return await writeKnowledge(request, async (target) => {
    const list = () => request.gateway.listWebsites(target)
    const existing = findExistingCreate(await list(), isSubmitted)
    return toWebsite(
      existing ??
        (await writeOnce(
          () => request.gateway.createWebsite(target, sent),
          list,
          isSubmitted,
        )),
      new Date(),
    )
  })
}

/** Saving restarts the crawl (status goes back to waiting); every field is sent. */
const updateWebsite = async (
  request: MetaBusinessAgentRequest,
  websiteId: string,
  input: WebsiteInput,
): Promise<Website> => {
  await assertWebsiteUrls(input)
  const sent = toMetaWebsiteInput(input)
  return await writeKnowledge(request, async (target) => {
    const list = () => request.gateway.listWebsites(target)
    findOrThrow(await list(), websiteId)
    return toWebsite(
      await writeOnce(
        () => request.gateway.updateWebsite(target, websiteId, sent),
        async () => (await list()).filter((site) => site.id === websiteId),
        (website) => hasSubmittedContent(website, sent),
      ),
      new Date(),
    )
  })
}

/** Meta answers a second delete with a 500: that is settled by listing (see `deleteConfirmed`). */
const removeWebsite = (
  request: MetaBusinessAgentRequest,
  websiteId: string,
): Promise<void> =>
  writeKnowledge(request, (target) =>
    deleteConfirmed(
      () => request.gateway.deleteWebsite(target, websiteId),
      () => request.gateway.listWebsites(target),
      (website) => website.id === websiteId,
    ),
  )

/** The websites Meta reads for the agent. */
export const metaBusinessAgentKnowledgeSourceOperations = {
  listWebsites,
  addWebsite,
  updateWebsite,
  removeWebsite,
}
