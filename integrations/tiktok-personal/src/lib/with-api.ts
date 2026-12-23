import type { Context } from "@chatbotx.io/sdk"
import type { API } from "tca-js"
import type { TiktokPersonalAuthValue } from "../schema"
import { forgetTiktokApi, getTiktokApi } from "./client"
import {
  isTiktokPersonalSessionError,
  toTiktokPersonalChannelError,
} from "./error-mapper"
import { logger } from "./logger"

/**
 * Flags the channel for a new QR scan. Best effort: a failure here must not
 * hide the session error the caller is about to throw.
 */
const markOfflineQuietly = async (
  ctx: Pick<Context<TiktokPersonalAuthValue>, "authStore">,
  reason: unknown,
): Promise<void> => {
  try {
    await ctx.authStore?.markOffline?.(reason)
  } catch (error) {
    logger.error(
      { err: error },
      "Failed to mark the TikTok personal channel offline",
    )
  }
}

/**
 * Runs one TikTok call with the account's logged-in API and maps its errors.
 * A refused session drops the cached login and flags the channel for a new
 * QR scan. Nothing is retried here: a send TikTok may already have delivered
 * must not go out twice.
 */
export const withTiktokApi = async <T>(
  ctx: Pick<Context<TiktokPersonalAuthValue>, "auth" | "authStore">,
  call: (api: API) => Promise<T>,
): Promise<T> => {
  try {
    const api = await getTiktokApi(ctx.auth)
    return await call(api)
  } catch (error) {
    const mapped = toTiktokPersonalChannelError(error)
    if (isTiktokPersonalSessionError(mapped)) {
      forgetTiktokApi(ctx.auth.tiktokUserId)
      await markOfflineQuietly(ctx, mapped)
    }
    throw mapped
  }
}
