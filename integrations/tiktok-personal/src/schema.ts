import type { EncryptedData } from "@chatbotx.io/encryption"
import type { BaseConfig } from "@chatbotx.io/sdk"
import { z } from "zod"

/**
 * The encrypted blob's shape, declared here rather than imported as a value:
 * this module loads with every integration registry, and a value import would
 * tie that load to `@chatbotx.io/encryption`. Pinned to `EncryptedData` below.
 */
const storedBlobSchema = z.object({
  v: z.literal(1),
  kid: z.string().optional(),
  iv: z.string().min(1),
  text: z.string().min(1),
  tag: z.string().min(1),
  aad: z.string().optional(),
}) satisfies z.ZodType<EncryptedData>

/**
 * The stored auth of a personal TikTok account. The TikTok Web session
 * (cookies, device id, request-signing keys) grants full access to the
 * person's TikTok, so it is never stored in clear: `session` is an AES-GCM
 * blob bound to the account id (see `lib/session.ts`). `tiktokUserId` is the
 * account's own TikTok uid.
 *
 * `proxy` is the channel's own list of forward proxies, encrypted the same
 * way (see `lib/proxy.ts`): every TikTok call of the account goes through
 * the one at `proxyActive` (not secret; the first when unset), and the
 * worker moves to the next working one when it dies. Accounts connected
 * before proxies existed have none and go out through the server.
 */
export const tiktokPersonalAuthSchema = z.object({
  authType: z.literal("custom"),
  tiktokUserId: z.string().trim().min(1),
  session: storedBlobSchema,
  proxy: storedBlobSchema.optional(),
  proxyActive: z.number().int().min(0).optional(),
})
export type TiktokPersonalAuthValue = z.infer<typeof tiktokPersonalAuthSchema>

/**
 * TikTok's "ticket guard": the key pair and server ticket TikTok Web signs
 * `message/send` with. Without it TikTok blocks the session after its first
 * send, so a login that did not capture it cannot be used to send.
 */
export const tiktokTicketGuardSchema = z.object({
  privateKey: z.string().min(1),
  publicKey: z.string().min(1),
  tsSign: z.string().min(1),
  ticket: z.string().min(1),
})

/** The decrypted TikTok Web session, exactly what `tca-js` needs to log in. */
export const tiktokPersonalSessionSchema = z.object({
  cookies: z
    .array(z.object({ name: z.string().min(1), value: z.string() }))
    .min(1),
  deviceId: z.string().trim().optional(),
  userAgent: z.string().trim().min(1),
  ticketGuard: tiktokTicketGuardSchema,
})
export type TiktokPersonalSession = z.infer<typeof tiktokPersonalSessionSchema>

export type TiktokPersonalConfig = BaseConfig & { tiktokUserId: string }

/**
 * What the worker's listener puts on an `incomingMessage` job: a trimmed,
 * JSON-safe copy of one 1:1 TikTok message. `peerId` is always the OTHER
 * person's uid (the contact), for messages they sent and for messages the
 * account owner sent to them (`fromSelf`) alike. The conversation ids and
 * `index` are kept because TikTok addresses every send, and every private
 * image download, by them.
 */
export const tiktokPersonalMessagePayloadSchema = z.object({
  kind: z.literal("message"),
  serverMessageId: z.string().min(1),
  clientMessageId: z.string().nullish(),
  conversationId: z.string().min(1),
  conversationShortId: z.string().min(1),
  index: z.string().min(1),
  peerId: z.string().min(1),
  fromSelf: z.boolean(),
  /** Epoch milliseconds. */
  createdAt: z.number().int().nonnegative().nullish(),
  messageKind: z.enum(["text", "image", "sticker", "video", "other"]),
  text: z.string().nullish(),
  image: z
    .object({
      uri: z.string(),
      url: z.string(),
      thumbUrl: z.string(),
      width: z.number(),
      height: z.number(),
      decryptKey: z.string(),
    })
    .nullish(),
  sticker: z
    .object({
      url: z.string(),
      width: z.number(),
      height: z.number(),
    })
    .nullish(),
  /** The raw JSON content, for kinds the channel only shows as text. */
  content: z.unknown().optional(),
})
export type TiktokPersonalMessagePayload = z.infer<
  typeof tiktokPersonalMessagePayloadSchema
>

export type TiktokPersonalActions = {
  /** Logs in with the stored session and returns the account's own profile. */
  verifySession: (props: { auth: TiktokPersonalAuthValue }) => Promise<{
    tiktokUserId: string
    displayName: string
    username: string | null
    avatar: string | null
  }>
}
