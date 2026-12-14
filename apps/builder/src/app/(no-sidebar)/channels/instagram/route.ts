import { instagramLoginTypes } from "@chatbotx.io/integration-instagram/apis/login-type"
import type { NextRequest } from "next/server"
import { z } from "zod"
import { startChannelConnect } from "@/features/channel-connect/lib/start-channel-connect"

/** `?login=direct|unified`: the option picked in the Add Instagram dialog. Anything else uses the credential's default. */
const loginParamSchema = z.enum(instagramLoginTypes).optional().catch(undefined)

/**
 * Reached only via a redirect from `/channels/create?channel=instagram-direct`
 * (never linked to directly) — a Server Component's render can't itself
 * start a `ConnectSession` down a path that could redirect to
 * `/channels/create?error=...` (see `createFirstWorkspace`), so this hands
 * off to `startChannelConnect`, shared with the sibling
 * `instagram-facebook`/`create/messenger` routes.
 */
export async function GET(req: NextRequest) {
  return await startChannelConnect(req, {
    provider: "instagram",
    instagramLoginType: loginParamSchema.parse(
      req.nextUrl.searchParams.get("login") ?? undefined,
    ),
    selectPath: (sessionId) =>
      `/channels/instagram/select?session=${sessionId}`,
  })
}
