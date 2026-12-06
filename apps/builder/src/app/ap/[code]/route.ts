import type { NextRequest } from "next/server"
import { redirectShortLink } from "@/lib/short-link-redirect"

export const dynamic = "force-dynamic"

/** Short personal appointment booking link; see `redirectShortLink`. */
export const GET = async (
  _request: NextRequest,
  context: { params: Promise<{ code: string }> },
) => {
  const { code } = await context.params
  return await redirectShortLink("appointment", code)
}
