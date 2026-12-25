import type {
  ChannelHealthItem,
  ChannelHealthStatus,
} from "@chatbotx.io/business"
import {
  type InstagramAuthValue,
  mapToChannelError as mapInstagramError,
} from "@chatbotx.io/integration-instagram"
import { getInstagramAccountHealthInfo } from "@chatbotx.io/integration-instagram/apis/account-health"
import { mapToChannelError as mapInstagramFacebookError } from "@chatbotx.io/integration-instagram-facebook"
import { getInstagramFacebookAccountHealthInfo } from "@chatbotx.io/integration-instagram-facebook/apis/account-health"
import {
  debugToken as debugInstagramFacebookToken,
  type DebugTokenData as InstagramFacebookDebugTokenData,
} from "@chatbotx.io/integration-instagram-facebook/apis/auth"
import {
  type MessengerAuthValue,
  mapToChannelError as mapMessengerError,
} from "@chatbotx.io/integration-messenger"
import {
  type DebugTokenData,
  debugToken as debugMessengerToken,
} from "@chatbotx.io/integration-messenger/apis/auth"
import { getPageSubscribedFields } from "@chatbotx.io/integration-messenger/apis/page"
import { getFacebookPageHealthInfo } from "@chatbotx.io/integration-messenger/apis/page-health"
import {
  mapToChannelError as mapThreadsError,
  type ThreadsAuthValue,
} from "@chatbotx.io/integration-threads"
import { getThreadsProfile } from "@chatbotx.io/integration-threads/apis/auth"
import {
  mapToChannelError as mapWhatsappError,
  type WhatsappAuthValue,
} from "@chatbotx.io/integration-whatsapp"
import {
  findPhoneNumberDetail,
  isWhatsappWebhookConfigured,
  normalizeWhatsappDisplayPhoneNumber,
} from "@chatbotx.io/integration-whatsapp/api/phone-number"
import { toAppAccessToken } from "@chatbotx.io/sdk"
import type { IntegrationRow } from "../registry"
import {
  expiryItem,
  factIfPresent,
  invalidTokenItem,
  item,
  NEVER_EXPIRES,
  shownWebhookUrl,
  str,
  unixToIso,
  validTokenItem,
  WEBHOOK_URL_NOT_VERIFIABLE,
} from "./items"
import type { LiveReader } from "./types"

type MetaDebugToken = DebugTokenData | InstagramFacebookDebugTokenData

/** Token rows from `debug_token`; an unreadable answer adds nothing. */
const debugTokenItems = (data: MetaDebugToken | null): ChannelHealthItem[] => {
  if (!data) {
    return []
  }
  const tokenRow =
    data.is_valid === false
      ? invalidTokenItem(data.error?.message ?? null)
      : validTokenItem()
  const expiry =
    data.expires_at === 0
      ? [item("tokenExpiresAt", NEVER_EXPIRES, "ok")]
      : expiryItem("tokenExpiresAt", unixToIso(data.expires_at))
  return [
    tokenRow,
    ...expiry,
    ...expiryItem(
      "dataAccessExpiresAt",
      unixToIso(data.data_access_expires_at),
    ),
    ...factIfPresent("scopes", data.scopes?.join(", ")),
  ]
}

/** `debug_token` needs the minting app's own app token; null when unknown or refused. */
const readDebugToken = async (
  auth: {
    clientId?: string
    clientSecret?: string
    tokens: { accessToken: string }
  },
  version: string | undefined,
  debug: typeof debugMessengerToken,
): Promise<MetaDebugToken | null> => {
  if (!(auth.clientId && auth.clientSecret)) {
    return null
  }
  try {
    return await debug({
      inputToken: auth.tokens.accessToken,
      appAccessToken: toAppAccessToken({
        clientId: auth.clientId,
        clientSecret: auth.clientSecret,
      }),
      version,
    })
  } catch {
    return null
  }
}

const messenger: LiveReader = {
  mapError: mapMessengerError,
  apiItems: {
    checks: ["token", "tokenExpiresAt", "webhook"],
    facts: ["followers", "category"],
  },
  read: async (row: IntegrationRow) => {
    const auth = row.auth as MessengerAuthValue
    const version = auth.metadata?.version
    const pageId = str(row.pageId) ?? auth.metadata.pageId
    const accessToken = auth.tokens.accessToken
    const [page, subscribedFields, debug] = await Promise.all([
      getFacebookPageHealthInfo({ accessToken, pageId, version }),
      getPageSubscribedFields({
        accessToken,
        version,
        appId: auth.clientId,
      }).catch(() => null),
      readDebugToken(auth, version, debugMessengerToken),
    ])
    let webhook: ChannelHealthItem[] = []
    if (subscribedFields) {
      webhook = [
        item(
          "webhook",
          subscribedFields.join(", ") || null,
          subscribedFields.length > 0 ? "ok" : "error",
        ),
      ]
    } else if (page.is_webhooks_subscribed !== undefined) {
      webhook = [
        item("webhook", null, page.is_webhooks_subscribed ? "ok" : "error"),
      ]
    }
    // An app saved without its secret cannot read back its own callback URL
    // (that needs the app token), so whether it points here stays unknown.
    const webhookUrl = auth.clientSecret
      ? []
      : [item("webhookUrl", WEBHOOK_URL_NOT_VERIFIABLE, "unknown")]
    return {
      account: {
        name: page.name,
        externalId: page.id,
        username: page.username ?? null,
        avatarUrl: page.picture?.data?.url ?? null,
        profileUrl: page.link ?? null,
      },
      items: [
        ...webhook,
        ...webhookUrl,
        ...debugTokenItems(debug),
        ...factIfPresent("followers", page.followers_count),
        ...factIfPresent("category", page.category),
        ...(page.is_published === false
          ? [item("accountStatus", "unpublished", "warning")]
          : []),
      ],
      syncName: page.name,
    }
  },
}

/** Instagram Login (graph.instagram.com) or unified login, one integration row type. */
const instagram: LiveReader = {
  mapError: mapInstagramError,
  apiItems: { checks: ["token"], facts: ["followers", "mediaCount"] },
  read: async (row: IntegrationRow) => {
    const auth = row.auth as InstagramAuthValue
    const account = await getInstagramAccountHealthInfo(auth)
    // Same name the connect flow stores: the unified login lists accounts by
    // username only; Instagram Login's /me stores the display name first.
    const name =
      auth.metadata.loginType === "unified"
        ? (account.username ?? null)
        : account.name || account.username || null
    return {
      account: {
        name: name ?? undefined,
        externalId: account.user_id ?? account.id ?? str(row.igId),
        username: account.username ?? null,
        avatarUrl: account.profile_picture_url ?? null,
        profileUrl: account.username
          ? `https://www.instagram.com/${account.username}`
          : null,
      },
      items: [
        ...expiryItem("tokenExpiresAt", auth.tokens.expiresAt),
        ...factIfPresent("accountType", account.account_type),
        ...factIfPresent("followers", account.followers_count),
        ...factIfPresent("mediaCount", account.media_count),
      ],
      syncName: name,
    }
  },
}

/** Instagram linked to a Facebook Page (Page token on graph.facebook.com). */
const instagramFacebook: LiveReader = {
  mapError: mapInstagramFacebookError,
  apiItems: {
    checks: ["token", "tokenExpiresAt"],
    facts: ["followers", "mediaCount"],
  },
  read: async (row: IntegrationRow) => {
    const auth = row.auth as InstagramAuthValue
    const version = auth.metadata?.version
    const igId = str(row.igId) ?? auth.metadata.igId
    const [account, debug] = await Promise.all([
      getInstagramFacebookAccountHealthInfo({
        accessToken: auth.tokens.accessToken,
        igId,
        version,
      }),
      readDebugToken(auth, version, debugInstagramFacebookToken),
    ])
    const name = account.name || account.username || null
    return {
      account: {
        name: name ?? undefined,
        externalId: account.id,
        username: account.username ?? null,
        avatarUrl: account.profile_picture_url ?? null,
        profileUrl: account.username
          ? `https://www.instagram.com/${account.username}`
          : null,
      },
      items: [
        ...debugTokenItems(debug),
        ...factIfPresent("followers", account.followers_count),
        ...factIfPresent("mediaCount", account.media_count),
      ],
      syncName: name,
    }
  },
}

const threads: LiveReader = {
  mapError: mapThreadsError,
  apiItems: { checks: ["token"], facts: [] },
  read: async (row: IntegrationRow) => {
    const auth = row.auth as ThreadsAuthValue
    const profile = await getThreadsProfile(
      auth.tokens.accessToken,
      auth.version,
    )
    return {
      account: {
        name: profile.username,
        externalId: profile.id,
        username: profile.username,
        avatarUrl: profile.threads_profile_picture_url ?? null,
        profileUrl: `https://www.threads.net/@${profile.username}`,
      },
      items: [...expiryItem("tokenExpiresAt", auth.tokens.expiresAt)],
      syncName: profile.username,
    }
  },
}

const QUALITY_STATUS: Record<string, ChannelHealthStatus> = {
  GREEN: "ok",
  YELLOW: "warning",
  RED: "error",
}
const NAME_STATUS: Record<string, ChannelHealthStatus> = {
  APPROVED: "ok",
  AVAILABLE_WITHOUT_REVIEW: "ok",
  PENDING_REVIEW: "warning",
  DECLINED: "error",
  EXPIRED: "error",
}

const whatsapp: LiveReader = {
  mapError: mapWhatsappError,
  apiItems: {
    checks: ["token", "qualityRating", "nameStatus", "webhook"],
    facts: ["phoneNumber", "messagingLimit"],
  },
  read: async (row: IntegrationRow) => {
    const auth = row.auth as WhatsappAuthValue
    const phone = await findPhoneNumberDetail(auth)
    const quality = phone.quality_rating
    const nameStatus = phone.name_status
    const isWebhookOurs = isWhatsappWebhookConfigured(
      phone.webhook_configuration,
      auth.metadata.webhookUrl,
    )
    // Whether to show the URL in full depends on that URL itself, not on the
    // combined check (our WABA callback can sit beside a foreign number one).
    const registeredUrl = phone.webhook_configuration?.application
    const webhookUrl = registeredUrl
      ? shownWebhookUrl(
          registeredUrl,
          registeredUrl === auth.metadata.webhookUrl,
        )
      : null
    return {
      account: {
        name: phone.verified_name,
        externalId: phone.id,
      },
      items: [
        ...factIfPresent("phoneNumber", phone.display_phone_number),
        ...(quality
          ? [
              item(
                "qualityRating",
                quality,
                QUALITY_STATUS[quality] ?? "unknown",
              ),
            ]
          : []),
        ...factIfPresent(
          "messagingLimit",
          phone.whatsapp_business_manager_messaging_limit,
        ),
        ...(nameStatus
          ? [
              item(
                "nameStatus",
                nameStatus,
                NAME_STATUS[nameStatus] ?? "unknown",
              ),
            ]
          : []),
        item("webhook", webhookUrl, isWebhookOurs ? "ok" : "error"),
        ...factIfPresent("accountType", phone.account_mode),
      ],
      // As the connect flow names the inbox: verified name, else the number.
      syncName:
        phone.verified_name?.trim() ||
        (phone.display_phone_number
          ? normalizeWhatsappDisplayPhoneNumber(phone.display_phone_number)
          : null),
    }
  },
}

export const metaReaders = {
  instagram,
  instagramFacebook,
  messenger,
  threads,
  whatsapp,
} as const
