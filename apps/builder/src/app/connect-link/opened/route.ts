import { connectLinkBundleService } from "@chatbotx.io/business/connect-link-bundle"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { NextResponse } from "next/server"
import { z } from "zod"
import {
  BUNDLE_OPENED_RULES,
  isLimitedByIp,
  isLimitedByLink,
} from "@/features/connect-links/lib/bundle-rate-limit"
import { bundleTokenSchema } from "@/features/connect-links/lib/bundle-token"
import { logger } from "@/lib/log"

const bodySchema = z.object({ token: bundleTokenSchema })

const respond = (status: number) =>
  new NextResponse(null, {
    status,
    headers: { "Cache-Control": "no-store" },
  })

/**
 * "Last opened" beacon, posted once by the hosted page after it hydrates. The
 * token travels in the body (never the URL), is never logged, and both
 * rate limits run before any lookup. The service writes at most once per
 * link per minute and leaves `revision` and `updatedAt` alone.
 */
export async function POST(request: Request) {
  if (await isLimitedByIp(BUNDLE_OPENED_RULES.ip, request.headers)) {
    return respond(429)
  }
  const parsed = bodySchema.safeParse(
    await request.json().catch(() => undefined),
  )
  if (!parsed.success) {
    return respond(400)
  }
  const { token } = parsed.data
  if (await isLimitedByLink(BUNDLE_OPENED_RULES.link, token)) {
    return respond(429)
  }
  try {
    await connectLinkBundleService.recordOpened(token)
    return respond(204)
  } catch (err) {
    if (err instanceof ChatbotXException && err.httpStatusCode === 410) {
      return respond(410)
    }
    logger.error({ err }, "connect link bundle beacon failed")
    return respond(500)
  }
}
