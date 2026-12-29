import { fetchAllCursorPages } from "@chatbotx.io/utils"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import { isTemporaryGraphError } from "../lib/error-mapper"
import { instagramGraphClient } from "../lib/http-client"
import { logger } from "../lib/logger"
import { exchangeLongLivedToken } from "./page"

const FACEBOOK_OAUTH_BASE = "https://www.facebook.com"

/**
 * Scopes of the channel login. Single source: the connect dialog and the
 * integration definition both read it. The Conversions API permission is not
 * here — the Ads tab connects it separately (`INSTAGRAM_CAPI_SCOPES`).
 */
export const INSTAGRAM_SCOPES = [
  "instagram_basic",
  "instagram_content_publish",
  // Deleting a post published through the API (`DELETE /{ig-media-id}`).
  "instagram_manage_contents",
  "instagram_manage_comments",
  "instagram_manage_engagement",
  "instagram_manage_messages",
  "pages_manage_metadata",
  "pages_show_list",
  "pages_messaging",
  "pages_read_engagement",
  "business_management",
]

export const INSTAGRAM_MANAGE_EVENTS_SCOPE = "instagram_manage_events"

/**
 * Scopes requested by the Conversions API connect on the Ads tab: the events
 * permission, `instagram_basic` to resolve the Instagram account, and
 * `pages_show_list` to read the linked page's access token. Kept apart from
 * `INSTAGRAM_SCOPES` so the channel login does not carry the CAPI permission.
 */
export const INSTAGRAM_CAPI_SCOPES = [
  INSTAGRAM_MANAGE_EVENTS_SCOPE,
  "instagram_basic",
  "pages_show_list",
]

export type InstagramAccount = {
  id: string
  name: string
  /** Absent when the profile could not be read for a temporary reason. */
  username?: string
  profile_picture_url?: string
  pageId: string
  pageAccessToken: string
}

type FacebookPageWithIg = {
  id: string
  name: string
  access_token: string
  instagram_business_account?: { id: string }
}

type InstagramUserResponse = {
  id: string
  name: string
  username: string
  profile_picture_url?: string
}

export function generateAuthUrl({
  clientId,
  version = DEFAULT_API_VERSION,
  redirectUrl,
  stateParams,
}: {
  clientId: string
  version?: string
  redirectUrl: string
  stateParams?: Record<string, unknown>
}): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUrl,
    scope: INSTAGRAM_SCOPES.join(","),
    response_type: "code",
    state: btoa(JSON.stringify(stateParams ?? {})),
  })
  return `${FACEBOOK_OAUTH_BASE}/${version}/dialog/oauth?${params.toString()}`
}

/**
 * OAuth dialog URL for the dedicated Conversions API connect: requests only
 * `INSTAGRAM_CAPI_SCOPES` and re-asks a previously declined permission, so a
 * partial grant cannot silently pass. Callers pass `flow: "metaCapi"` in
 * `stateParams` so the callback stores a separate CAPI token.
 */
export function generateCapiAuthUrl({
  clientId,
  version = DEFAULT_API_VERSION,
  redirectUrl,
  stateParams,
}: {
  clientId: string
  version?: string
  redirectUrl: string
  stateParams?: Record<string, unknown>
}): string {
  const params = new URLSearchParams({
    auth_type: "rerequest",
    client_id: clientId,
    redirect_uri: redirectUrl,
    scope: INSTAGRAM_CAPI_SCOPES.join(","),
    response_type: "code",
    state: btoa(JSON.stringify(stateParams ?? {})),
  })
  return `${FACEBOOK_OAUTH_BASE}/${version}/dialog/oauth?${params.toString()}`
}

/** Docs: https://developers.facebook.com/docs/graph-api/reference/debug_token */
export type DebugTokenData = {
  scopes?: string[]
  is_valid?: boolean
  /** Unix seconds; 0 when the token never expires. */
  expires_at?: number
  /** Unix seconds after which the token can no longer read user data. */
  data_access_expires_at?: number
  error?: { code?: number; message?: string; subcode?: number }
}

export function toAppAccessToken(credentials: {
  clientId: string
  clientSecret: string
}): string {
  return `${credentials.clientId}|${credentials.clientSecret}`
}

export function debugToken({
  inputToken,
  appAccessToken,
  version = DEFAULT_API_VERSION,
  retry,
  signal,
}: {
  inputToken: string
  appAccessToken: string
  version?: string
  /** Overrides the client's retries for this call; `0` makes it one request. */
  retry?: number
  /** Aborts the whole call, response body included (a ky `timeout` stops at the headers). */
  signal?: AbortSignal
}): Promise<DebugTokenData> {
  const endpoint = `${version}/debug_token`

  return rescue(endpoint, async () => {
    const res: { data?: DebugTokenData } = await instagramGraphClient.get(
      endpoint,
      {
        searchParams: {
          input_token: inputToken,
        },
        headers: {
          Authorization: `Bearer ${appAccessToken}`,
        },
        ...(retry === undefined ? {} : { retry }),
        ...(signal === undefined ? {} : { signal }),
      },
    )
    return res.data ?? {}
  })
}

/**
 * The permissions a Facebook user token holds, as `GET /me/permissions`
 * reports them: only entries whose status is `granted` (a declined or expired
 * permission is not listed).
 */
export function getGrantedPermissions(
  userAccessToken: string,
  version: string = DEFAULT_API_VERSION,
): Promise<string[]> {
  const endpoint = `${version}/me/permissions`

  return rescue(endpoint, async () => {
    const res: { data?: { permission: string; status: string }[] } =
      await instagramGraphClient.get(endpoint, {
        headers: { Authorization: `Bearer ${userAccessToken}` },
      })
    return (res.data ?? [])
      .filter((entry) => entry.status === "granted")
      .map((entry) => entry.permission)
  })
}

export function hasInstagramManageEventsScope(
  scopes: string[] | undefined,
): boolean {
  return Boolean(scopes?.includes(INSTAGRAM_MANAGE_EVENTS_SCOPE))
}

export function exchangeCodeForToken(
  settings: { clientId: string; clientSecret: string; version?: string },
  code: string,
  redirectUrl: string,
): Promise<string> {
  const { version = DEFAULT_API_VERSION } = settings
  const endpoint = `${version}/oauth/access_token`

  return rescue(endpoint, async () => {
    const res: { access_token: string } = await instagramGraphClient.get(
      endpoint,
      {
        searchParams: {
          client_id: settings.clientId,
          client_secret: settings.clientSecret,
          redirect_uri: redirectUrl,
          code,
        },
      },
    )
    return exchangeLongLivedToken(settings, res.access_token)
  })
}

export type FacebookUser = {
  id: string
  name: string
  avatarUrl?: string
}

export function getFacebookUser(
  userAccessToken: string,
  version: string = DEFAULT_API_VERSION,
): Promise<FacebookUser> {
  const endpoint = `${version}/me`

  return rescue(endpoint, async () => {
    const res: {
      id: string
      name: string
      picture?: { data?: { url?: string } }
    } = await instagramGraphClient.get(endpoint, {
      searchParams: {
        fields: "id,name,picture.width(200).height(200)",
        access_token: userAccessToken,
      },
    })
    return {
      id: res.id,
      name: res.name,
      avatarUrl: res.picture?.data?.url,
    }
  })
}

/**
 * The page access token and linked Instagram account of one page, read straight
 * from the page node: no `/me/accounts` paging and no per-account profile calls.
 * `null` when the user has no role on the page (Graph then omits
 * `access_token`) or the page has no linked Instagram account.
 */
export async function getPageInstagramAccess(input: {
  pageId: string
  userAccessToken: string
  version?: string
}): Promise<{ igId: string; pageAccessToken: string } | null> {
  const endpoint = `${input.version ?? DEFAULT_API_VERSION}/${input.pageId}`
  const page = await rescue(endpoint, () =>
    instagramGraphClient.get<{
      access_token?: string
      instagram_business_account?: { id?: string }
    }>(endpoint, {
      searchParams: {
        fields: "access_token,instagram_business_account",
        access_token: input.userAccessToken,
      },
    }),
  )
  const igId = page.instagram_business_account?.id
  return page.access_token && igId
    ? { igId, pageAccessToken: page.access_token }
    : null
}

/**
 * 50 rows a page: Meta rejects a page of Pages that carries too much data
 * (error code 1), and 50 stays clear of it with these few fields.
 */
const GRAPH_PAGE_LIMIT = 50
/** 50 × 40 = 2,000 Pages per edge: the same ceiling the Messenger picker uses. */
const GRAPH_MAX_PAGES = 40
const PAGE_FIELDS = "id,name,access_token,instagram_business_account"
/** Business portfolios read at once, so a user in many of them cannot fan out unbounded. */
const BUSINESS_BATCH_SIZE = 5
/** Instagram profile lookups run at once. */
const INSTAGRAM_LOOKUP_BATCH_SIZE = 10

type FacebookBusiness = { id: string }

function fetchAllGraphPages<T>(
  endpoint: string,
  fields: string,
  accessToken: string,
): Promise<T[]> {
  return fetchAllCursorPages<T>({
    endpoint,
    fields,
    accessToken,
    // Arrow wrapper keeps `this` bound to the client instance.
    get: (pageEndpoint, options) =>
      instagramGraphClient.get(pageEndpoint, options),
    limit: GRAPH_PAGE_LIMIT,
    maxPages: GRAPH_MAX_PAGES,
  })
}

/** Pages the user holds a role on directly, every page of `/me/accounts`. */
function getDirectPages(
  userAccessToken: string,
  version: string,
): Promise<FacebookPageWithIg[]> {
  const endpoint = `${version}/me/accounts`
  return rescue(endpoint, () =>
    fetchAllGraphPages<FacebookPageWithIg>(
      endpoint,
      PAGE_FIELDS,
      userAccessToken,
    ),
  )
}

/** The owned and client Pages of one Business portfolio; a failing edge is skipped. */
async function getBusinessPortfolioPages(
  businessId: string,
  userAccessToken: string,
  version: string,
): Promise<FacebookPageWithIg[]> {
  const edges = ["owned_pages", "client_pages"] as const
  const pagesPerEdge = await Promise.all(
    edges.map(async (edge) => {
      const endpoint = `${version}/${businessId}/${edge}`
      try {
        return await rescue(endpoint, () =>
          fetchAllGraphPages<FacebookPageWithIg>(
            endpoint,
            PAGE_FIELDS,
            userAccessToken,
          ),
        )
      } catch (error) {
        logger.warn(
          { err: error, businessId, edge },
          "Instagram connect: could not read the Pages of a Business portfolio",
        )
        return []
      }
    }),
  )
  return pagesPerEdge.flat()
}

/**
 * Pages reachable only through a Business portfolio. `/me/accounts` lists a
 * Page only when the person holds a role on it directly, so an Instagram
 * account linked to a Page the person manages through a Business portfolio
 * never showed up there and the connect ended with "no Instagram account".
 * Best-effort: any failure falls back to the direct Pages alone.
 */
async function getBusinessManagedPages(
  userAccessToken: string,
  version: string,
): Promise<FacebookPageWithIg[]> {
  const endpoint = `${version}/me/businesses`
  let businesses: FacebookBusiness[]
  try {
    businesses = await rescue(endpoint, () =>
      fetchAllGraphPages<FacebookBusiness>(endpoint, "id", userAccessToken),
    )
  } catch (error) {
    logger.warn(
      { err: error },
      "Instagram connect: could not list Business portfolios, using direct Pages only",
    )
    return []
  }

  const pages: FacebookPageWithIg[] = []
  for (let index = 0; index < businesses.length; index += BUSINESS_BATCH_SIZE) {
    const batch = businesses.slice(index, index + BUSINESS_BATCH_SIZE)
    const batchPages = await Promise.all(
      batch.map((business) =>
        getBusinessPortfolioPages(business.id, userAccessToken, version),
      ),
    )
    pages.push(...batchPages.flat())
  }
  return pages
}

/**
 * One entry per Page that has an Instagram account linked and a Page token
 * (a Page reached without enough access carries no `access_token` and could
 * not send or receive messages). A direct Page wins over the same Page seen
 * again through a Business portfolio.
 */
export function selectPagesWithInstagram(
  pages: FacebookPageWithIg[],
): FacebookPageWithIg[] {
  const byPageId = new Map<string, FacebookPageWithIg>()
  for (const page of pages) {
    if (
      page.access_token &&
      page.instagram_business_account?.id &&
      !byPageId.has(page.id)
    ) {
      byPageId.set(page.id, page)
    }
  }
  return [...byPageId.values()]
}

async function getInstagramAccountOfPage(
  page: FacebookPageWithIg,
  version: string,
): Promise<InstagramAccount | null> {
  const igId = page.instagram_business_account?.id
  if (!igId) {
    return null
  }

  const igEndpoint = `${version}/${igId}`
  try {
    const igRes: InstagramUserResponse = await rescue(igEndpoint, async () =>
      instagramGraphClient.get<InstagramUserResponse>(igEndpoint, {
        searchParams: {
          fields: "id,name,username,profile_picture_url",
          access_token: page.access_token,
        },
      }),
    )
    return {
      id: igRes.id,
      name: igRes.name,
      username: igRes.username,
      profile_picture_url: igRes.profile_picture_url,
      pageId: page.id,
      pageAccessToken: page.access_token,
    }
  } catch (error) {
    // The profile only names the account in the picker; connecting needs the
    // Instagram id and the Page token, both already in hand. With every Page
    // selected these lookups burst and Meta rate-limits them, which used to
    // drop every account and end with "no Instagram account". A permission
    // failure still drops it: such an account could not message either.
    if (isTemporaryGraphError(error)) {
      logger.warn(
        { err: error, pageId: page.id, igId },
        "Instagram connect: listed an Instagram account without its profile after a temporary failure",
      )
      return {
        id: igId,
        name: page.name,
        pageId: page.id,
        pageAccessToken: page.access_token,
      }
    }
    logger.warn(
      { err: error, pageId: page.id, igId },
      "Instagram connect: skipped an Instagram account whose profile could not be read",
    )
    return null
  }
}

/**
 * Every Instagram account the person can connect: the ones linked to Pages
 * they hold a role on directly, plus the ones linked to Pages they reach
 * through a Business portfolio. One entry per Instagram account.
 */
export async function getUserInstagramAccounts(
  userAccessToken: string,
  version: string = DEFAULT_API_VERSION,
): Promise<InstagramAccount[]> {
  const [directPages, businessPages] = await Promise.all([
    getDirectPages(userAccessToken, version),
    getBusinessManagedPages(userAccessToken, version),
  ])
  const pagesWithIg = selectPagesWithInstagram([
    ...directPages,
    ...businessPages,
  ])

  const accounts: InstagramAccount[] = []
  const seenInstagramIds = new Set<string>()
  for (
    let index = 0;
    index < pagesWithIg.length;
    index += INSTAGRAM_LOOKUP_BATCH_SIZE
  ) {
    const batch = pagesWithIg.slice(index, index + INSTAGRAM_LOOKUP_BATCH_SIZE)
    const batchAccounts = await Promise.all(
      batch.map((page) => getInstagramAccountOfPage(page, version)),
    )
    for (const account of batchAccounts) {
      if (account && !seenInstagramIds.has(account.id)) {
        seenInstagramIds.add(account.id)
        accounts.push(account)
      }
    }
  }

  logger.debug(
    {
      directPageCount: directPages.length,
      businessPageCount: businessPages.length,
      pagesWithInstagramCount: pagesWithIg.length,
      accountCount: accounts.length,
    },
    "Instagram connect: listed Instagram accounts",
  )
  return accounts
}
