import type { Context } from "@chatbotx.io/sdk"
import type { API } from "zca-js"
import type { ZaloPersonalAuthValue } from "../schema"
import { forgetZaloApi, getZaloApi } from "./client"
import {
  isZaloPersonalSessionError,
  toZaloPersonalChannelError,
  toZaloPersonalLoginError,
} from "./error-mapper"
import { logger } from "./logger"

/**
 * Flags the channel for a new QR scan. Best effort: a failure here must not
 * hide the session error the caller is about to throw.
 */
const markOfflineQuietly = async (
  ctx: Pick<Context<ZaloPersonalAuthValue>, "authStore">,
  reason: unknown,
): Promise<void> => {
  try {
    await ctx.authStore?.markOffline?.(reason)
  } catch (error) {
    logger.error(
      { err: error },
      "Failed to mark the Zalo personal channel offline",
    )
  }
}

/**
 * Runs one Zalo call with the account's logged-in API and maps its errors.
 * A refused login flags the channel for reconnection; a session error from
 * the call itself drops the cached login, so the next call logs in afresh
 * (and flags the channel if Zalo refuses that too). Nothing is retried here:
 * a send Zalo may already have delivered must not go out twice.
 */
export const withZaloApi = async <T>(
  ctx: Pick<Context<ZaloPersonalAuthValue>, "auth" | "authStore">,
  call: (api: API) => Promise<T>,
): Promise<T> => {
  let api: API
  try {
    api = await getZaloApi(ctx.auth)
  } catch (error) {
    const mapped = toZaloPersonalLoginError(error)
    if (isZaloPersonalSessionError(mapped)) {
      await markOfflineQuietly(ctx, mapped)
    }
    throw mapped
  }
  try {
    return await call(api)
  } catch (error) {
    const mapped = toZaloPersonalChannelError(error)
    if (isZaloPersonalSessionError(mapped)) {
      forgetZaloApi(ctx.auth.zaloUserId)
    }
    throw mapped
  }
}
