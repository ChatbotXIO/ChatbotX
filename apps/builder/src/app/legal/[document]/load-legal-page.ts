import {
  type ServedLegalPage,
  tenantLegalPagesService,
} from "@chatbotx.io/business/tenant-legal-pages"
import { cache } from "react"
import { getDomainFromHeader, getOriginUrlFromHeader } from "@/lib/domain"

const REQUESTED_SLUG = /^\/legal\/([^/]*)/

/** The page, its metadata and the not-found boundary of one request share this lookup, so one request runs one query. */
export const loadLegalPage = cache(
  async (slug: string): Promise<ServedLegalPage> =>
    await tenantLegalPagesService.serveByHost({
      host: await getDomainFromHeader(),
      slug,
    }),
)

const decodeSegment = (segment: string): string => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return ""
  }
}

/** The same lookup for a not-found boundary, which gets no params: the slug comes from the `x-url` the proxy set ("" when unreadable). */
export const loadRequestedLegalPage = async (): Promise<ServedLegalPage> => {
  const originUrl = await getOriginUrlFromHeader()
  const pathname = URL.canParse(originUrl) ? new URL(originUrl).pathname : ""
  return await loadLegalPage(
    decodeSegment(REQUESTED_SLUG.exec(pathname)?.[1] ?? ""),
  )
}
