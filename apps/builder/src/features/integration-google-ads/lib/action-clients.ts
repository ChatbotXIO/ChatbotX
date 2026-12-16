import { createMiddleware } from "next-safe-action"
import { adsActionClient, adsActionClientAllowExpired } from "@/lib/safe-action"
import { assertNotGoogleAdsSupportSession } from "./google-ads-exception"

const rejectGoogleAdsSupportSession = createMiddleware<{
  ctx: { isSupportSession: boolean }
}>().define(async ({ ctx, next }) => {
  await assertNotGoogleAdsSupportSession(ctx.isSupportSession)
  return await next({ ctx })
})

export const googleAdsActionClient = adsActionClient.use(
  rejectGoogleAdsSupportSession,
)

/** Disconnecting and abandoning a connect stay available after a trial expiry (invariant 14). */
export const googleAdsActionClientAllowExpired =
  adsActionClientAllowExpired.use(rejectGoogleAdsSupportSession)
