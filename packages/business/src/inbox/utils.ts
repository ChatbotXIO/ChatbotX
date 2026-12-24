import type { ChannelType } from "@chatbotx.io/database/partials"
import type { InboxWithIntegrations } from "@chatbotx.io/database/types"
import {
  ZALO_DEFAULT_GREETING,
  zaloDynamicParamLink,
} from "../ads-tracking-link/zalo-link"
import { encodeRef, type RefConfig } from "../referral"

type LinkConfig = {
  url: string
  refKey: string
  refValue?: string
}

/**
 * Channels whose inbound webhook actually extracts a `ref` and hands it to
 * `runRef`. Every other channel can still have a *link* built (it opens the
 * chat), but the ref is dropped on arrival — so any surface whose whole
 * purpose is delivering a ref must gate on this.
 *
 * messenger  integrations/messenger/src/handlers/message/incoming-message.ts
 * instagram  integrations/instagram/src/handlers/message/incoming-message.ts
 *            integrations/instagram-facebook/src/handlers/message/incoming-message.ts
 * telegram   integrations/telegram/src/handlers/message/incoming-message.ts (`/start <param>`)
 * whatsapp   integrations/whatsapp/src/handlers/message/incomming-message.ts (`/ref-` prefix)
 * webchat    apps/builder/src/app/(no-sidebar)/webchat/page.tsx
 *
 * NOT capable — both hardcode `ref: null` on the way in:
 * zalo       integrations/zalo/src/handlers/message/incoming-message/index.ts
 * tiktok     integrations/tiktok/src/handlers/message/incoming-message.ts
 * (`tiktok.me` below is not a real host either.)
 * Implementing extraction at either site means adding the channel here and
 * nothing else.
 *
 * Zalo is not here either: it reads only an Ads tracking-link ref, from the
 * user's `dynamic_param` (a user detail call, not the webhook), never a ref
 * link, QR code, poll or minigame ref.
 *
 * LINE is not here: it reads only an Ads tracking-link ref, sent as visible
 * text (`/ref-at_<id>`, `integrations/line/.../incoming-message.ts`), never a
 * ref link, QR code, poll or minigame ref.
 */
export const REF_CAPABLE_CHANNELS = [
  "messenger",
  "instagram",
  "whatsapp",
  "telegram",
  "webchat",
] as const satisfies readonly ChannelType[]

export function canReceiveRef(channel: ChannelType): boolean {
  return (REF_CAPABLE_CHANNELS as readonly string[]).includes(channel)
}

/**
 * Channels a *minigame share link* may be minted for: ref-capable minus
 * `webchat`. Referral credit is guarded only by "the invitee is a different
 * `Contact`", which every other channel backs with a real account identity.
 * A webchat visitor in a private window is a brand-new `Contact` every time,
 * so a webchat share link is self-farmable up to `maxSharesPerPerson` by the
 * sharer alone. Reflinks and QR codes keep using `canReceiveRef` — they hand
 * out no per-invitee reward, so the same identity gap does not pay.
 */
export const MINIGAME_SHARE_CHANNELS = REF_CAPABLE_CHANNELS.filter(
  (channel) => channel !== "webchat",
)

export function canShareMinigame(channel: ChannelType): boolean {
  return (MINIGAME_SHARE_CHANNELS as readonly string[]).includes(channel)
}

/**
 * Channels every "open chat" link list leaves out (Get Link dialog, ref link
 * API and chat widget): SMTP has no chat link and `tiktok.me` is not a real
 * host.
 */
export const NON_LINKABLE_CHANNELS = [
  "smtp",
  "tiktok",
] as const satisfies readonly ChannelType[]

export function isLinkableChannel(channel: ChannelType): boolean {
  return !(NON_LINKABLE_CHANNELS as readonly string[]).includes(channel)
}

/**
 * Channels with no "open chat" deep link that the ref link chat widget still
 * lists by linking to the account's public profile instead. Neither channel
 * passes a ref through, so the profile link never carries one — and it stays
 * out of `buildInboxLink`, whose callers (flow Get Link, email buttons) need
 * a link that actually starts a flow.
 */
export const PROFILE_LINK_CHANNELS = [
  "threads",
  "tiktok",
] as const satisfies readonly ChannelType[]

export function isProfileLinkChannel(channel: ChannelType): boolean {
  return (PROFILE_LINK_CHANNELS as readonly string[]).includes(channel)
}

/**
 * Public profile URL of a Threads or TikTok inbox, e.g.
 * `https://www.threads.com/@shop`. TikTok's handle is the inbox `sourceId`
 * (stamped at connect) rather than `integrationTiktok.auth`, which also holds
 * the OAuth tokens. Undefined for other channels or a missing handle.
 */
export function buildInboxProfileLink(
  inbox: InboxWithIntegrations,
): string | undefined {
  if (inbox.channel === "threads") {
    return toProfileUrl("www.threads.com", inbox.integrationThreads?.username)
  }
  if (inbox.channel === "tiktok") {
    return toProfileUrl("www.tiktok.com", inbox.sourceId)
  }
}

const NON_DIGITS = /\D/g

function zaloPersonalLink(
  phoneNumber: string | null | undefined,
): LinkConfig | undefined {
  const digits = phoneNumber?.replace(NON_DIGITS, "") ?? ""
  if (digits.length < 8) {
    return
  }
  const national = digits.startsWith("84") ? `0${digits.slice(2)}` : digits
  return {
    url: `https://zalo.me/${national}`,
    refKey: "ref",
    refValue: undefined,
  }
}

/** Prefix of a ref sent as visible text (WhatsApp, LINE). */
const VISIBLE_REF_PREFIX = "/ref-"

/**
 * `https://line.me/R/oaMessage/<LINE ID>/?<text>`: opens the account's chat
 * with `/ref-<ref>` typed in (docs only, not checked on a real payload).
 */
const lineOaMessageLink = (basicId: string, ref: string): string =>
  `https://line.me/R/oaMessage/${encodeURIComponent(basicId)}/?${encodeURIComponent(`${VISIBLE_REF_PREFIX}${ref}`)}`

/**
 * `wa.me/<number>` takes the full international number in digits only
 * (faq.whatsapp.com/5913398998672934), so the display number ("+84 90 123
 * 4567") loses its `+`, spaces and dashes. A number without digits (legacy
 * rows default it to "") has no link: `wa.me/` alone opens no chat.
 */
function whatsappLinkConfig(
  displayPhoneNumber: string | null | undefined,
  refValue: string | undefined,
): LinkConfig | undefined {
  const digits = displayPhoneNumber?.replace(/\D/g, "") ?? ""
  if (!digits) {
    return
  }
  return {
    url: `https://wa.me/${digits}`,
    refKey: "text",
    refValue: refValue ? `${VISIBLE_REF_PREFIX}${refValue}` : undefined,
  }
}

function toProfileUrl(host: string, handle: string | null | undefined) {
  return handle ? `https://${host}/@${encodeURIComponent(handle)}` : undefined
}

export function buildInboxLink(
  appUrl: string,
  inbox: InboxWithIntegrations,
  refConfig?: RefConfig,
  /** The greeting of a Zalo tracking link; null or absent: the default. */
  zaloGreeting?: string | null,
): string | undefined {
  const refValue = refConfig ? encodeRef(refConfig) : undefined
  const allLinkConfigs: Record<ChannelType, LinkConfig | undefined> = {
    messenger: {
      url: `https://m.me/${inbox.sourceId}`,
      refKey: "ref",
      refValue,
    },
    instagram: {
      url: `https://ig.me/m/${inbox.integrationInstagram?.username}`,
      refKey: "ref",
      refValue,
    },
    threads: undefined,
    whatsapp: whatsappLinkConfig(
      inbox.integrationWhatsapp?.displayPhoneNumber,
      refValue,
    ),
    // The bot's username (stored as the integration's name at connect), not
    // the inbox name a member can rename. Telegram's `start` takes up to 64
    // of `A-Za-z0-9_-` (core.telegram.org/bots/features#deep-linking).
    telegram: inbox.integrationTelegram?.name
      ? {
          url: `https://t.me/${inbox.integrationTelegram.name}`,
          refKey: "start",
          refValue,
        }
      : undefined,
    zalo: {
      url: `https://zalo.me/${inbox.sourceId}`,
      refKey: "ref",
      refValue,
    },
    // LINE has no hidden ref: only a tracking link gets the `oaMessage` link
    // that pre-fills `/ref-<ref>` in the chat box (developers.line.biz "Using
    // LINE URL scheme"), which the customer sees and sends; any other ref
    // gets the add-friend link. Built below: the text is the whole query.
    line: inbox.integrationLine?.basicId
      ? {
          url: `https://line.me/R/ti/p/${inbox.integrationLine.basicId}`,
          refKey: "ref",
          refValue: undefined,
        }
      : undefined,
    // A personal account is reached at zalo.me/<phone> (national form); it
    // has no ref parameter, and without a known phone there is no link.
    zaloPersonal: zaloPersonalLink(inbox.integrationZaloPersonal?.phoneNumber),
    webchat: {
      url: `${appUrl}/webchat?workspaceId=${inbox.workspaceId}&webchatId=${inbox.sourceId}`,
      refKey: "ref",
      refValue,
    },
    tiktok: {
      url: `https://tiktok.me/${inbox.sourceId}`,
      refKey: "ref",
      refValue,
    },
    // The account's profile page; TikTok has no ref parameter for a DM.
    tiktokPersonal: inbox.integrationTiktokPersonal?.username
      ? {
          url: `https://www.tiktok.com/@${inbox.integrationTiktokPersonal.username}`,
          refKey: "ref",
          refValue: undefined,
        }
      : undefined,
    smtp: undefined,
    api: undefined,
    // A phone number has no shareable deep link.
    voice: undefined,
    sms: undefined,
    omnichannel: undefined,
  }
  const config = allLinkConfigs[inbox.channel as ChannelType]

  if (!config) {
    return
  }
  if (
    inbox.channel === "line" &&
    refConfig?.type === "tracking-link" &&
    refValue &&
    inbox.integrationLine?.basicId
  ) {
    return lineOaMessageLink(inbox.integrationLine.basicId, refValue)
  }
  // Zalo drops `?ref=`: only a tracking link gets the `dynamic_param` link.
  if (
    inbox.channel === "zalo" &&
    refConfig?.type === "tracking-link" &&
    refValue &&
    inbox.sourceId
  ) {
    return zaloDynamicParamLink({
      oaId: inbox.sourceId,
      greeting: zaloGreeting ?? ZALO_DEFAULT_GREETING,
      ref: refValue,
    })
  }

  const url = new URL(config.url)
  if (config.refValue) {
    url.searchParams.set(config.refKey, config.refValue)
  }
  return url.toString()
}

export function getInboxLinks(
  appUrl: string,
  inboxes: InboxWithIntegrations[],
  refConfig?: RefConfig,
): { inbox: InboxWithIntegrations; url: string }[] {
  return inboxes
    .map((inbox) => {
      const url = buildInboxLink(appUrl, inbox, refConfig)
      if (!url) {
        return null
      }
      return { inbox, url }
    })
    .filter(
      (item): item is { inbox: InboxWithIntegrations; url: string } =>
        item !== null,
    )
}

export function buildPostLink(channel: ChannelType, postId: string): string {
  const allLinkConfigs: Record<ChannelType, string> = {
    messenger: `https://fb.com/${postId}`,
    instagram: "",
    threads: "",
    whatsapp: "",
    telegram: "",
    zalo: "",
    zaloPersonal: "",
    line: "",
    tiktok: "",
    tiktokPersonal: "",
    webchat: "",
    smtp: "",
    api: "",
    voice: "",
    sms: "",
    omnichannel: "",
  }

  return allLinkConfigs[channel]
}

export function buildMessageLink(
  channel: ChannelType,
  messageId: string,
): string {
  const allLinkConfigs: Record<ChannelType, string> = {
    messenger: `https://fb.com/${messageId}`,
    instagram: `https://instagram.com/p/${messageId}`,
    threads: "",
    whatsapp: "",
    telegram: "",
    zalo: "",
    zaloPersonal: "",
    line: "",
    tiktok: "",
    tiktokPersonal: "",
    webchat: "",
    smtp: "",
    api: "",
    voice: "",
    sms: "",
    omnichannel: "",
  }

  return allLinkConfigs[channel]
}
