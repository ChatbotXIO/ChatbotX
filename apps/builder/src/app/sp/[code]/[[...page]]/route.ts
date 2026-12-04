import type { NextRequest } from "next/server"
import { redirectShortLink } from "@/lib/short-link-redirect"

export const dynamic = "force-dynamic"

/**
 * Short personal web shop link, `/sp/<code>[/cart | /categories |
 * /products/<id>][?vendor=…&category=…]`; see `redirectShortLink`.
 */
export const GET = async (
  request: NextRequest,
  context: { params: Promise<{ code: string; page?: string[] }> },
) => {
  const { code, page } = await context.params
  return await redirectShortLink("shop", code, {
    page: page ?? [],
    searchParams: request.nextUrl.searchParams,
  })
}
