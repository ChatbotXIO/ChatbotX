import type { z } from "zod"
import type { websiteInput, websiteResource } from "../schema/knowledge-sources"

export type WebsiteRow = z.infer<typeof websiteResource>
/** What a website create or update sends, without the route ids. */
export type WebsiteFields = z.infer<
  ReturnType<typeof websiteInput<Record<never, never>>>
>
export type CrawlMode = WebsiteRow["crawl"]

export const CRAWL_MODES = [
  "wholeSite",
  "onlyTheseUrls",
] as const satisfies readonly CrawlMode[]

export const isCrawlMode = (value: unknown): value is CrawlMode =>
  CRAWL_MODES.some((mode) => mode === value)

/** The form's text: every list is one entry per line. */
export type WebsiteDraft = {
  id: string | null
  crawl: CrawlMode
  url: string
  pages: string
  includeSubdomains: string
  includeUrlPatterns: string
  excludeSubdomains: string
  excludeUrlPatterns: string
}

export const EMPTY_WEBSITE_DRAFT: WebsiteDraft = {
  id: null,
  crawl: "wholeSite",
  url: "",
  pages: "",
  includeSubdomains: "",
  includeUrlPatterns: "",
  excludeSubdomains: "",
  excludeUrlPatterns: "",
}

export type WebsiteFormErrorKey =
  | "addressInvalid"
  | "addressNotHttps"
  | "addressCredentials"
  | "pagesRequired"

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i

const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)

/** A bare "shop.example" is read as https; the server decides what is public. */
const normalizeAddress = (address: string): string => {
  const trimmed = address.trim()
  return SCHEME_PATTERN.test(trimmed) ? trimmed : `https://${trimmed}`
}

/** https only and no user name or password in the address. */
const checkWebsiteAddress = (address: string): WebsiteFormErrorKey | null => {
  let parsed: URL
  try {
    parsed = new URL(normalizeAddress(address))
  } catch {
    return "addressInvalid"
  }
  if (parsed.protocol !== "https:") {
    return "addressNotHttps"
  }
  return parsed.username || parsed.password ? "addressCredentials" : null
}

export type WebsiteFieldsResult =
  | { ok: true; fields: WebsiteFields }
  | { ok: false; error: WebsiteFormErrorKey }

export const websiteFieldsFromDraft = (
  draft: WebsiteDraft,
): WebsiteFieldsResult => {
  const urlError = checkWebsiteAddress(draft.url)
  if (urlError) {
    return { ok: false, error: urlError }
  }
  const url = normalizeAddress(draft.url)
  // Kept with a list of pages too: a site set up elsewhere may combine both.
  const filters = {
    includeSubdomains: lines(draft.includeSubdomains),
    includeUrlPatterns: lines(draft.includeUrlPatterns),
    excludeSubdomains: lines(draft.excludeSubdomains),
    excludeUrlPatterns: lines(draft.excludeUrlPatterns),
  }
  if (draft.crawl === "wholeSite") {
    return { ok: true, fields: { crawl: "wholeSite", url, ...filters } }
  }
  const urls = lines(draft.pages).map(normalizeAddress)
  if (urls.length === 0) {
    return { ok: false, error: "pagesRequired" }
  }
  const pageError = lines(draft.pages)
    .map(checkWebsiteAddress)
    .find((error) => error !== null)
  return pageError
    ? { ok: false, error: pageError }
    : { ok: true, fields: { crawl: "onlyTheseUrls", url, urls, ...filters } }
}

/** The fields a saved website was created with; re-saving them restarts reading. */
export const websiteFieldsFromRow = (row: WebsiteRow): WebsiteFields => {
  const filters = {
    includeSubdomains: row.includeSubdomains,
    includeUrlPatterns: row.includeUrlPatterns,
    excludeSubdomains: row.excludeSubdomains,
    excludeUrlPatterns: row.excludeUrlPatterns,
  }
  return row.crawl === "wholeSite"
    ? { crawl: "wholeSite", url: row.url, ...filters }
    : { crawl: "onlyTheseUrls", url: row.url, urls: row.urls, ...filters }
}

export const websiteDraftFromRow = (row: WebsiteRow): WebsiteDraft => ({
  id: row.id,
  crawl: row.crawl,
  url: row.url,
  pages: row.urls.join("\n"),
  includeSubdomains: row.includeSubdomains.join("\n"),
  includeUrlPatterns: row.includeUrlPatterns.join("\n"),
  excludeSubdomains: row.excludeSubdomains.join("\n"),
  excludeUrlPatterns: row.excludeUrlPatterns.join("\n"),
})
