"use server"

import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { z } from "zod"
import {
  COMMENT_HELPER_RESULT_PARAM,
  HELPER_INVITE_RESULT_PATH,
} from "@/features/integration-messenger/comment-helpers/lib/paths"
import { startHelperInviteOAuth } from "@/features/integration-messenger/comment-helpers/lib/start-helper-invite-oauth"
import { checkApiRateLimit } from "@/lib/rate-limit/api-rate-limit"
import { getGuestClientIp } from "@/lib/rate-limit/guest-rate-limit"

const START_LIMIT = 20
// 32 random bytes, base64url: anything else is never a link we made.
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)

/**
 * "Continue with Facebook" on the invite page. A POST, so a link preview
 * (chat unfurlers, scanners) that only GETs the page never starts a login.
 */
export async function startHelperInviteAction(formData: FormData) {
  const parsed = tokenSchema.safeParse(formData.get("token"))
  const { limited } = await checkApiRateLimit({
    scope: "helper-invite-start-rate-limit",
    key: getGuestClientIp(await headers()),
    limit: START_LIMIT,
  })
  if (limited || !parsed.success) {
    redirect(
      `${HELPER_INVITE_RESULT_PATH}?${COMMENT_HELPER_RESULT_PARAM}=${limited ? "rateLimited" : "helperInviteUnusable"}`,
    )
  }
  await startHelperInviteOAuth(parsed.data)
}
