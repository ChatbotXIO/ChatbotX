import {
  getPublicHostFromRequest,
  getPublicOriginFromRequest,
  getPublicProtocolFromRequest,
} from "@chatbotx.io/utils"
import { getSessionCookie } from "better-auth/cookies"
import { headers } from "next/headers"
import { type NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth/auth"
import {
  portalInternalUrl,
  resolvePortalDestination,
} from "@/lib/portal-rewrites"
import { isPublicRoute } from "@/lib/public-routes"
import { httpLogger } from "./lib/log"

const signinPath = "/auth/sign-in"

async function _logRequest(request: NextRequest) {
  try {
    // biome-ignore lint/suspicious/noExplicitAny: safe to use any
    const headers = Object.fromEntries(request.headers as any)
    const body = await request.clone().json()
    httpLogger.info(
      {
        headers,
        body,
      },
      `LOG ${request.method} ${request.url}`,
    )
  } catch {
    // Body might be empty or not JSON
    httpLogger.info(
      {
        headers,
      },
      `LOG ${request.method} ${request.url} (Empty or not JSON)`,
    )
  }
}

export async function proxy(request: NextRequest) {
  // await logRequest(request)

  const { pathname, search } = request.nextUrl

  // Before the session check: the portal authenticates its own routes, and
  // buyers, webhooks and its static assets carry no builder session.
  const portalUrl = portalInternalUrl()
  const portalDestination = portalUrl
    ? resolvePortalDestination(pathname, portalUrl)
    : null
  if (portalDestination) {
    return NextResponse.rewrite(new URL(`${portalDestination}${search}`))
  }
  // Not a builder page, and public: matched above only to be forwarded.
  if (pathname === "/pricing") {
    return NextResponse.next()
  }

  if (isPublicRoute(pathname)) {
    return attachProxyUrl(request)
  }

  const cookies = getSessionCookie(request)
  if (!cookies) {
    return NextResponse.redirect(buildSigninUrl(request, pathname, search))
  }

  // Verify the session is valid
  const session = await auth.api.getSession({
    headers: await headers(),
  })
  if (!session) {
    return NextResponse.redirect(buildSigninUrl(request, pathname, search))
  }

  return attachProxyUrl(request)
}

function attachProxyUrl(request: NextRequest): NextResponse {
  const originUrl = new URL(request.url)
  originUrl.host = getPublicHostFromRequest(request)
  originUrl.protocol = getPublicProtocolFromRequest(request)
  originUrl.port = ""

  const requestHeaders = new Headers(request.headers)
  requestHeaders.set("x-url", originUrl.toString())
  requestHeaders.set("x-domain", originUrl.hostname)

  return NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  })
}

function buildSigninUrl(
  request: NextRequest,
  pathname: string,
  search: string,
): URL {
  const publicOrigin = getPublicOriginFromRequest(request)
  const signinUrl = new URL(signinPath, publicOrigin)
  signinUrl.searchParams.set(
    "callbackURL",
    `${publicOrigin}${pathname}${search}`,
  )
  return signinUrl
}

export const config = {
  matcher: [
    "/((?!zalo_verifier|pricing|chat-widget|assets|ws|storage|_next/static|_next/image|favicon.ico|avatars|.*.svg|brand|openapi.json|dynamic-image/|media/attachment/|media/avatar/|mini-game/).*)",
    "/api/presigned-upload",
    // Excluded by the pattern above, but forwarded to the billing portal:
    // `/pricing`, and portal paths such as its `.svg` files.
    "/pricing",
    "/portal/:path*",
  ],
}
