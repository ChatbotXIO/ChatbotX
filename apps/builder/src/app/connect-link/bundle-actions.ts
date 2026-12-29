"use server"

import { integrationTypes } from "@chatbotx.io/database/partials"
import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { z } from "zod"
import {
  BUNDLE_START_RULES,
  isLimitedByIp,
  isLimitedByLink,
} from "@/features/connect-links/lib/bundle-rate-limit"
import {
  bundlePagePath,
  bundleTokenSchema,
} from "@/features/connect-links/lib/bundle-token"
import {
  readConnectLinkCookie,
  setConnectLinkCookie,
} from "@/features/connect-links/lib/link-cookie"
import { startBundleAttempt } from "@/features/connect-links/lib/start-bundle-attempt"
import { setConnectSessionBindingCookie } from "@/lib/connect-session-browser-binding"

const UNKNOWN_LINK_PATH = "/connect-link/unknown"

/** Minted per card when the page renders: the same click twice is one attempt. */
const ATTEMPT_TOKEN_PATTERN = /^[A-Za-z0-9-]{16,64}$/

const startBundleAttemptSchema = z.object({
  token: bundleTokenSchema,
  provider: integrationTypes,
  attemptToken: z.string().regex(ATTEMPT_TOKEN_PATTERN),
})

/**
 * Connect on one card of a standing link. A failure goes back to the link's
 * page with a reason, never a stack trace. Rate limits run before any lookup.
 */
export async function startConnectLinkBundleAttemptAction(formData: FormData) {
  const parsed = startBundleAttemptSchema.safeParse({
    token: formData.get("token"),
    provider: formData.get("provider"),
    attemptToken: formData.get("attemptToken"),
  })
  if (!parsed.success) {
    redirect(UNKNOWN_LINK_PATH)
  }
  const { token, provider, attemptToken } = parsed.data
  if (
    (await isLimitedByIp(BUNDLE_START_RULES.ip, await headers())) ||
    (await isLimitedByLink(BUNDLE_START_RULES.link, token))
  ) {
    redirect(bundlePagePath(token, "rateLimited"))
  }

  const result = await startBundleAttempt({
    token,
    provider,
    attemptToken,
    browserCookie: await readConnectLinkCookie(),
  })
  if (result.kind === "failed") {
    redirect(bundlePagePath(token, result.reason))
  }
  if (result.cookie) {
    await setConnectLinkCookie(result.cookie)
  }
  if (result.browserBinding) {
    await setConnectSessionBindingCookie(
      result.browserBinding.session,
      result.browserBinding.secret,
    )
  }
  redirect(result.redirectTo)
}
