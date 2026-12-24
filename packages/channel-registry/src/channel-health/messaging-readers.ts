import type { ChannelHealthItem } from "@chatbotx.io/business"
import {
  getBotInfo,
  getMessageQuota,
  getMessageQuotaConsumption,
  getWebhookEndpoint,
  type LineAuthValue,
  mapToChannelError as mapLineError,
} from "@chatbotx.io/integration-line"
import {
  getMe,
  getWebhookInfo,
  mapToChannelError as mapTelegramError,
  type TelegramAuthValue,
  type TelegramWebhookInfo,
} from "@chatbotx.io/integration-telegram"
import {
  mapToChannelError as mapTiktokError,
  type TiktokAuthValue,
} from "@chatbotx.io/integration-tiktok"
import { getUserInfo } from "@chatbotx.io/integration-tiktok/apis/user"
import {
  getZaloOAProfile,
  mapToChannelError as mapZaloError,
  type ZaloAuthValue,
} from "@chatbotx.io/integration-zalo"
import type { IntegrationRow } from "../registry"
import {
  expiryItem,
  factIfPresent,
  isOurWebhookUrl,
  item,
  shownWebhookUrl,
  str,
  unixToIso,
} from "./items"
import type { ChannelHealthContext, LiveReader } from "./types"

const HTTP_NOT_FOUND = 404

/** Updates Telegram holds for a webhook that is not taking them. */
const PENDING_UPDATES_WARNING = 100
/** A delivery error older than this is history, not a live problem. */
const RECENT_ERROR_MS = 24 * 60 * 60 * 1000

// The callback the connect flow registers (`/integrations/<channel>/webhook`).
const TELEGRAM_WEBHOOK_PATH = "/integrations/telegram/webhook"
const LINE_WEBHOOK_PATH = "/integrations/line/webhook"

const telegramWebhookItems = (
  webhook: TelegramWebhookInfo,
  botId: string | null,
  context: ChannelHealthContext,
): ChannelHealthItem[] => {
  const isOurs =
    botId !== null &&
    isOurWebhookUrl(webhook.url, {
      origin: context.callbackOrigin,
      path: TELEGRAM_WEBHOOK_PATH,
      param: "botId",
      value: botId,
    })
  const lastErrorAt = unixToIso(webhook.last_error_date)
  const isRecentError =
    lastErrorAt !== null &&
    Date.now() - Date.parse(lastErrorAt) < RECENT_ERROR_MS
  return [
    item("webhook", null, isOurs ? "ok" : "error"),
    ...factIfPresent("webhookUrl", shownWebhookUrl(webhook.url, isOurs)),
    item(
      "pendingUpdates",
      webhook.pending_update_count,
      webhook.pending_update_count > PENDING_UPDATES_WARNING ? "warning" : "ok",
    ),
    ...(webhook.last_error_message
      ? [
          item(
            "webhookError",
            lastErrorAt,
            isRecentError ? "error" : "warning",
            webhook.last_error_message,
          ),
        ]
      : []),
  ]
}

const telegram: LiveReader = {
  mapError: mapTelegramError,
  apiItems: {
    checks: ["token", "webhook", "pendingUpdates"],
    facts: ["webhookUrl"],
  },
  read: async (row: IntegrationRow, context: ChannelHealthContext) => {
    const auth = row.auth as TelegramAuthValue
    // getMe proves the token and names the bot; the webhook read is separate,
    // so its failure only leaves the webhook rows unread ("—").
    const [bot, webhookItems] = await Promise.all([
      getMe(auth),
      getWebhookInfo(auth)
        .then((webhook) =>
          telegramWebhookItems(webhook, str(row.botId), context),
        )
        .catch(() => []),
    ])
    const username = bot.username ?? null
    return {
      account: {
        name: username ?? bot.first_name,
        externalId: String(bot.id),
        username,
        profileUrl: username ? `https://t.me/${username}` : null,
      },
      items: [...webhookItems],
      syncName: username,
    }
  },
}

/** LINE answers 404 when no webhook URL is set: that is "no webhook", not a failure. */
const readLineWebhook = async (
  auth: LineAuthValue,
  channelId: string | null,
  context: ChannelHealthContext,
): Promise<ChannelHealthItem[]> => {
  try {
    const endpoint = await getWebhookEndpoint(auth)
    const isOurs =
      channelId !== null &&
      isOurWebhookUrl(endpoint.endpoint, {
        origin: context.callbackOrigin,
        path: LINE_WEBHOOK_PATH,
        param: "channelId",
        value: channelId,
      })
    return [
      item("webhook", null, endpoint.active && isOurs ? "ok" : "error"),
      ...factIfPresent(
        "webhookUrl",
        shownWebhookUrl(endpoint.endpoint, isOurs),
      ),
    ]
  } catch (error) {
    // LINE answers 404 when no URL is set: a real "no webhook". Any other
    // failure leaves the row unread, shown as "—".
    return mapLineError(error).httpStatusCode === HTTP_NOT_FOUND
      ? [item("webhook", null, "error")]
      : []
  }
}

const readLineQuota = async (
  auth: LineAuthValue,
): Promise<ChannelHealthItem[]> => {
  try {
    const [quota, usage] = await Promise.all([
      getMessageQuota(auth),
      getMessageQuotaConsumption(auth),
    ])
    if (quota.type !== "limited" || quota.value === undefined) {
      return [item("messagingLimit", `${usage.totalUsage}`, "ok")]
    }
    return [
      item(
        "messagingLimit",
        `${usage.totalUsage} / ${quota.value}`,
        usage.totalUsage >= quota.value ? "error" : "ok",
      ),
    ]
  } catch {
    return []
  }
}

const line: LiveReader = {
  mapError: mapLineError,
  apiItems: {
    checks: ["token", "webhook", "messagingLimit"],
    facts: ["webhookUrl", "chatMode"],
  },
  read: async (row: IntegrationRow, context: ChannelHealthContext) => {
    const auth = row.auth as LineAuthValue
    const [bot, webhook, quota] = await Promise.all([
      getBotInfo(auth),
      readLineWebhook(auth, str(row.channelId), context),
      readLineQuota(auth),
    ])
    return {
      account: {
        name: bot.displayName,
        externalId: bot.userId,
        username: bot.premiumId ?? bot.basicId,
        avatarUrl: bot.pictureUrl ?? null,
      },
      items: [...webhook, ...quota, ...factIfPresent("chatMode", bot.chatMode)],
      syncName: bot.displayName,
    }
  },
}

const zalo: LiveReader = {
  mapError: mapZaloError,
  apiItems: {
    checks: ["token"],
    facts: ["verified", "followers", "category"],
  },
  read: async (row: IntegrationRow) => {
    const auth = row.auth as ZaloAuthValue
    const oa = await getZaloOAProfile(auth.tokens.accessToken)
    return {
      account: {
        name: oa.name,
        externalId: oa.oa_id ? String(oa.oa_id) : null,
        username: oa.oa_alias ?? null,
        avatarUrl: oa.avatar || null,
      },
      items: [
        ...expiryItem("tokenExpiresAt", auth.tokens.expiresAt),
        ...(oa.is_verified === undefined
          ? []
          : [item("verified", oa.is_verified, oa.is_verified ? "ok" : null)]),
        ...factIfPresent("followers", oa.num_follower),
        ...factIfPresent("category", oa.cate_name),
        ...(oa.package_name
          ? [
              item(
                "accountStatus",
                oa.package_name,
                null,
                oa.package_valid_through_date ?? null,
              ),
            ]
          : []),
      ],
      syncName: oa.name,
    }
  },
}

const tiktok: LiveReader = {
  mapError: mapTiktokError,
  apiItems: { checks: ["token"], facts: [] },
  read: async (row: IntegrationRow) => {
    const auth = row.auth as TiktokAuthValue
    const user = await getUserInfo({ accessToken: auth.tokens.accessToken })
    return {
      account: {
        name: user.display_name,
        externalId: user.open_id,
        username: user.username || null,
        avatarUrl: user.avatar_url || null,
        profileUrl: user.username
          ? `https://www.tiktok.com/@${user.username}`
          : null,
      },
      items: [...expiryItem("tokenExpiresAt", auth.tokens.expiresAt)],
      syncName: user.display_name || null,
    }
  },
}

export const messagingReaders = { line, telegram, tiktok, zalo } as const
