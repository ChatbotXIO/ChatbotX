import { z } from "zod"
import { googleAdsUploadMethodSchema } from "./google-ads"

export const credentialTypes = z.enum([
  "whatsapp",
  "messenger",
  "instagram",
  "instagramFacebook",
  "threads",
  "google",
  "googleAds",
  "zalo",
  "giphy",
  "stripe",
  "smtp",
  "paddle",
  "paypal",
  "custom_payment",
  "midtrans",
  "sepay",
  "tiktok",
  "tiktokPublishing",
  "make",
  "ai_openai",
  "ai_gemini",
  "ai_claude",
  "ai_deepseek",
  "ai_openrouter",
])
export type CredentialType = z.infer<typeof credentialTypes>

/**
 * AI providers a seller (platform or reseller) can store their own API key for,
 * to sell prepaid AI credit on it. Mirrors the provider ids of `aiProviders` in
 * `@chatbotx.io/ai` minus `muse` (this package cannot import that one).
 */
export const aiKeyProviders = z.enum([
  "openai",
  "gemini",
  "claude",
  "deepseek",
  "openrouter",
])
export type AiKeyProvider = z.infer<typeof aiKeyProviders>

// ─── Per-provider full credential schemas (every field, public + secret) ─────
// `value` stores the full object encrypted. `publicConfig` is a `.pick()`
// projection of the same fields that are safe to read without decrypting.

export const whatsappCredentialSchema = z.object({
  clientId: z.string(),
  version: z.string(),
  configId: z.string(),
  systemUserId: z.string(),
  businessId: z.string().optional(),
  businessName: z.string(),
  verifyToken: z.string(),
  clientSecret: z.string(),
  systemUserToken: z.string(),
  // Optional: the credential `value` is stored encrypted as one object, so a
  // required field would fail to parse every row written before this shipped.
  // Embedded Signup `config_id` used by the Ads tab's dedicated Conversions API
  // connect, kept apart from `configId` so the channel login can drop the CAPI
  // permission.
  capiConfigId: z.string().optional(),
})
export type WhatsappCredential = z.infer<typeof whatsappCredentialSchema>

export const whatsappCredentialPublicSchema = whatsappCredentialSchema.pick({
  clientId: true,
  version: true,
  configId: true,
  systemUserId: true,
  businessId: true,
  businessName: true,
  verifyToken: true,
  capiConfigId: true,
})
export type WhatsappCredentialPublic = z.infer<
  typeof whatsappCredentialPublicSchema
>

export const messengerCredentialSchema = z.object({
  clientId: z.string(),
  version: z.string(),
  verifyToken: z.string(),
  clientSecret: z.string(),
  // Optional: the credential `value` is stored encrypted as one object, so a
  // required field would fail to parse every row written before this shipped.
  marketingMessagesConfigId: z.string().optional(),
})
export type MessengerCredential = z.infer<typeof messengerCredentialSchema>

export const messengerCredentialPublicSchema = messengerCredentialSchema.pick({
  clientId: true,
  version: true,
  verifyToken: true,
  marketingMessagesConfigId: true,
})
export type MessengerCredentialPublic = z.infer<
  typeof messengerCredentialPublicSchema
>

const instagramCredentialBaseSchema = z.object({
  clientId: z.string(),
  version: z.string(),
  verifyToken: z.string(),
  clientSecret: z.string(),
})

export const instagramCredentialSchema = instagramCredentialBaseSchema.extend({
  // Meta no longer offers Instagram Login to newly-created apps. When set,
  // this is the Facebook Login for Business configuration used by Unified
  // Login. Optional keeps every pre-Unified encrypted credential readable.
  unifiedLoginConfigId: z.string().optional(),
  // The Instagram Login app kept next to the Unified Login (Meta) app. Its App
  // ID (public) and secret (never public) offer the Instagram Login option,
  // and the secret is accepted on the webhooks that app signs: channels
  // connected through it, before or after the move to Unified Login.
  legacyClientId: z.string().optional(),
  legacyClientSecret: z.string().optional(),
})
export type InstagramCredential = z.infer<typeof instagramCredentialSchema>

export const instagramCredentialPublicSchema = instagramCredentialSchema.pick({
  clientId: true,
  version: true,
  verifyToken: true,
  unifiedLoginConfigId: true,
  legacyClientId: true,
})
export type InstagramCredentialPublic = z.infer<
  typeof instagramCredentialPublicSchema
>

export const instagramFacebookCredentialSchema = instagramCredentialBaseSchema
export type InstagramFacebookCredential = z.infer<
  typeof instagramFacebookCredentialSchema
>

export const instagramFacebookCredentialPublicSchema =
  instagramFacebookCredentialSchema.pick({
    clientId: true,
    version: true,
    verifyToken: true,
  })
export type InstagramFacebookCredentialPublic = z.infer<
  typeof instagramFacebookCredentialPublicSchema
>

export const threadsCredentialSchema = z.object({
  clientId: z.string(),
  version: z.string(),
  verifyToken: z.string(),
  clientSecret: z.string(),
})
export type ThreadsCredential = z.infer<typeof threadsCredentialSchema>

export const threadsCredentialPublicSchema = threadsCredentialSchema.pick({
  clientId: true,
  version: true,
  verifyToken: true,
})
export type ThreadsCredentialPublic = z.infer<
  typeof threadsCredentialPublicSchema
>

export const googleCredentialSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
  verifyToken: z.string(),
})
export type GoogleCredential = z.infer<typeof googleCredentialSchema>

export const googleCredentialPublicSchema = googleCredentialSchema.pick({
  clientId: true,
})
export type GoogleCredentialPublic = z.infer<
  typeof googleCredentialPublicSchema
>

// Google Ads has its OWN OAuth app, separate from `google` (Sheets / Calendar /
// sign-in): the sensitive `adwords` scope needs its own Google OAuth
// verification, which must not gate the other Google features. The developer
// token (optional; Google ignores it since 2026-09) is a secret and never part of
// the public projection; only the non-secret boolean `hasDeveloperToken` is
// exposed so the admin form can show whether one is configured.
// `uploadMethod` is not secret and is public.
export const googleAdsCredentialSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
  // Optional: Google ignores the developer token since the 2026-09 sunset.
  developerToken: z.string().optional(),
  // Absent (every row saved before the choice existed) = Data Manager.
  uploadMethod: googleAdsUploadMethodSchema.optional(),
})
export type GoogleAdsCredential = z.infer<typeof googleAdsCredentialSchema>

export const googleAdsCredentialPublicSchema = googleAdsCredentialSchema
  .pick({ clientId: true, uploadMethod: true, developerToken: true })
  .transform(({ developerToken, ...rest }) => ({
    ...rest,
    hasDeveloperToken: Boolean(developerToken),
  }))
export type GoogleAdsCredentialPublic = z.infer<
  typeof googleAdsCredentialPublicSchema
>

export const zaloCredentialSchema = z.object({
  clientId: z.string(),
  version: z.string(),
  verifyToken: z.string(),
  clientSecret: z.string(),
})
export type ZaloCredential = z.infer<typeof zaloCredentialSchema>

export const zaloCredentialPublicSchema = zaloCredentialSchema.pick({
  clientId: true,
  version: true,
  verifyToken: true,
})
export type ZaloCredentialPublic = z.infer<typeof zaloCredentialPublicSchema>

export const giphyCredentialSchema = z.object({
  apiKey: z.string(),
})
export type GiphyCredential = z.infer<typeof giphyCredentialSchema>

export const giphyCredentialPublicSchema = giphyCredentialSchema.pick({})
export type GiphyCredentialPublic = z.infer<typeof giphyCredentialPublicSchema>

export const stripeCredentialSchema = z.object({
  publishableKey: z.string(),
  verifyToken: z.string(),
  secretKey: z.string(),
  /** The Connect OAuth app (`ca_…`) stores connect their own account with. */
  connectClientId: z.string().optional(),
  /**
   * The Connect webhook created on save (`connect: true`), which receives the
   * events of every connected store. Secret: never in the public config.
   */
  connectWebhookEndpointId: z.string().optional(),
  connectWebhookSecret: z.string().optional(),
  /** The Stripe account the key belongs to, so a key of another is caught. */
  platformAccountId: z.string().optional(),
})
export type StripeCredential = z.infer<typeof stripeCredentialSchema>

export const stripeCredentialPublicSchema = stripeCredentialSchema.pick({
  publishableKey: true,
  verifyToken: true,
  connectClientId: true,
})
export type StripeCredentialPublic = z.infer<
  typeof stripeCredentialPublicSchema
>

export const smtpCredentialSchema = z.object({
  host: z.string(),
  port: z.number().int().positive(),
  username: z.string(),
  password: z.string(),
  fromEmail: z.string().email(),
  fromName: z.string().optional(),
})
export type SmtpCredential = z.infer<typeof smtpCredentialSchema>

export const smtpCredentialPublicSchema = smtpCredentialSchema.omit({
  password: true,
})
export type SmtpCredentialPublic = z.infer<typeof smtpCredentialPublicSchema>

export const paddleCredentialSchema = z.object({
  vendorId: z.string(),
  vendorAuthCode: z.string(),
  publicKey: z.string().optional(),
  verifyToken: z.string().optional(),
})
export type PaddleCredential = z.infer<typeof paddleCredentialSchema>

export const paddleCredentialPublicSchema = paddleCredentialSchema.pick({
  vendorId: true,
})
export type PaddleCredentialPublic = z.infer<
  typeof paddleCredentialPublicSchema
>

export const paypalModeSchema = z.enum(["sandbox", "live"])
export type PaypalMode = z.infer<typeof paypalModeSchema>

// PayPal REST app. `webhookId` is filled by the enterprise billing layer when
// it auto-registers the webhook, so it is optional until the first save has
// run. `clientSecret` never leaves the encrypted blob.
export const paypalCredentialSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
  mode: paypalModeSchema,
  webhookId: z.string().optional(),
})
export type PaypalCredential = z.infer<typeof paypalCredentialSchema>

export const paypalCredentialPublicSchema = paypalCredentialSchema.pick({
  clientId: true,
  mode: true,
  webhookId: true,
})
export type PaypalCredentialPublic = z.infer<
  typeof paypalCredentialPublicSchema
>

// Custom payment provider (reseller/platform collects the money itself and
// reports back through the signed API). `signingSecret` signs outgoing
// webhooks; `apiKeyHash` is the sha256 of the inbound API key (the key itself
// is shown once and never stored). Both are optional until first rotated.
//
// `collectionMethod` picks who collects the money: the owner's own system
// (`webhook`, the default and what rows saved before this field mean) or one of
// the built-in aggregator adapters, whose own credentials live in the
// `midtrans` / `sepay` rows below.
export const customPaymentCollectionMethodSchema = z.enum([
  "webhook",
  "midtrans",
  "sepay",
])
export type CustomPaymentCollectionMethod = z.infer<
  typeof customPaymentCollectionMethodSchema
>

export const customPaymentCredentialSchema = z.object({
  webhookUrl: z.string().url(),
  paymentUrlTemplate: z.string().optional(),
  displayName: z.string(),
  signingSecret: z.string().optional(),
  apiKeyHash: z.string().optional(),
  collectionMethod: customPaymentCollectionMethodSchema.optional(),
})
export type CustomPaymentCredential = z.infer<
  typeof customPaymentCredentialSchema
>

export const customPaymentCredentialPublicSchema =
  customPaymentCredentialSchema.pick({
    webhookUrl: true,
    paymentUrlTemplate: true,
    displayName: true,
    collectionMethod: true,
  })
export type CustomPaymentCredentialPublic = z.infer<
  typeof customPaymentCredentialPublicSchema
>

// Midtrans (Indonesia: Snap — bank VA, QRIS, GoPay, cards). `serverKey` signs
// and authenticates server calls and never leaves the encrypted blob;
// `clientKey` is public.
export const midtransModeSchema = z.enum(["sandbox", "production"])
export type MidtransMode = z.infer<typeof midtransModeSchema>

export const midtransCredentialSchema = z.object({
  serverKey: z.string(),
  clientKey: z.string(),
  mode: midtransModeSchema,
})
export type MidtransCredential = z.infer<typeof midtransCredentialSchema>

export const midtransCredentialPublicSchema = midtransCredentialSchema.pick({
  clientKey: true,
  mode: true,
})
export type MidtransCredentialPublic = z.infer<
  typeof midtransCredentialPublicSchema
>

// SePay (Vietnam: reads bank transfers from many banks, VietQR). `apiKey`
// authenticates SePay's webhook; the bank fields only build the transfer QR.
export const sepayCredentialSchema = z.object({
  apiKey: z.string(),
  bankCode: z.string(),
  accountNumber: z.string(),
  accountName: z.string(),
})
export type SepayCredential = z.infer<typeof sepayCredentialSchema>

export const sepayCredentialPublicSchema = sepayCredentialSchema.pick({
  bankCode: true,
  accountNumber: true,
  accountName: true,
})
export type SepayCredentialPublic = z.infer<typeof sepayCredentialPublicSchema>

/**
 * Which halves of the TikTok channel a credential serves. Absent on credentials
 * saved before the switches existed — read as both on. Messaging off is what
 * an app for EEA, Swiss or UK accounts needs: TikTok never grants those
 * accounts `message.list.*`, so asking for them blocks the connect outright.
 */
export const tiktokChannelFeaturesSchema = z.object({
  messaging: z.boolean(),
  comments: z.boolean(),
})
export type TiktokChannelFeaturesValue = z.infer<
  typeof tiktokChannelFeaturesSchema
>

/** What a credential without stored features behaves as. */
export const TIKTOK_DEFAULT_CHANNEL_FEATURES: TiktokChannelFeaturesValue = {
  messaging: true,
  comments: true,
}

export const tiktokCredentialSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
  features: tiktokChannelFeaturesSchema.optional(),
})
export type TiktokCredential = z.infer<typeof tiktokCredentialSchema>

export const tiktokCredentialPublicSchema = tiktokCredentialSchema.pick({
  clientId: true,
  features: true,
})
export type TiktokCredentialPublic = z.infer<
  typeof tiktokCredentialPublicSchema
>

// TikTok publishing is its OWN app (Login Kit + Content Posting API at
// open.tiktokapis.com), separate from `tiktok` (the Business Messaging inbox
// app). Different client key, different tokens, never shared.
export const tiktokPublishingCredentialSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
})
export type TiktokPublishingCredential = z.infer<
  typeof tiktokPublishingCredentialSchema
>

export const tiktokPublishingCredentialPublicSchema =
  tiktokPublishingCredentialSchema.pick({ clientId: true })
export type TiktokPublishingCredentialPublic = z.infer<
  typeof tiktokPublishingCredentialPublicSchema
>

export const makeCredentialSchema = z.object({
  inviteUrl: z.string().url(),
})
export type MakeCredential = z.infer<typeof makeCredentialSchema>

export const makeCredentialPublicSchema = makeCredentialSchema.pick({
  inviteUrl: true,
})
export type MakeCredentialPublic = z.infer<typeof makeCredentialPublicSchema>

// Seller AI key, one credential type per provider (the unique index is per
// `(userId, type)`). Every provider shares one shape. `apiKey` never leaves the
// encrypted blob. Unlike the `.pick()` projections above, the public schema
// derives `keyLast4` from `apiKey` (the credential service parses the full
// config with it), so writers pass `{ apiKey }` only and the hint cannot drift.
export const aiKeyCredentialSchema = z.object({
  apiKey: z.string().min(1),
})
export type AiKeyCredential = z.infer<typeof aiKeyCredentialSchema>

/** Keys shorter than this get no hint, so a short key is never shown whole. */
const AI_KEY_MIN_LENGTH_FOR_HINT = 8

export const aiKeyCredentialPublicSchema = aiKeyCredentialSchema.transform(
  ({ apiKey }) => ({
    keyLast4:
      apiKey.length >= AI_KEY_MIN_LENGTH_FOR_HINT ? apiKey.slice(-4) : "",
  }),
)
export type AiKeyCredentialPublic = z.infer<typeof aiKeyCredentialPublicSchema>

export const aiKeyCredentialTypeByProvider = {
  openai: "ai_openai",
  gemini: "ai_gemini",
  claude: "ai_claude",
  deepseek: "ai_deepseek",
  openrouter: "ai_openrouter",
} as const satisfies Record<AiKeyProvider, CredentialType> & {
  [P in AiKeyProvider]: `ai_${P}`
}

export const credentialSchemas = {
  whatsapp: whatsappCredentialSchema,
  messenger: messengerCredentialSchema,
  instagram: instagramCredentialSchema,
  instagramFacebook: instagramFacebookCredentialSchema,
  threads: threadsCredentialSchema,
  google: googleCredentialSchema,
  googleAds: googleAdsCredentialSchema,
  zalo: zaloCredentialSchema,
  giphy: giphyCredentialSchema,
  stripe: stripeCredentialSchema,
  smtp: smtpCredentialSchema,
  paddle: paddleCredentialSchema,
  paypal: paypalCredentialSchema,
  custom_payment: customPaymentCredentialSchema,
  midtrans: midtransCredentialSchema,
  sepay: sepayCredentialSchema,
  tiktok: tiktokCredentialSchema,
  tiktokPublishing: tiktokPublishingCredentialSchema,
  make: makeCredentialSchema,
  ai_openai: aiKeyCredentialSchema,
  ai_gemini: aiKeyCredentialSchema,
  ai_claude: aiKeyCredentialSchema,
  ai_deepseek: aiKeyCredentialSchema,
  ai_openrouter: aiKeyCredentialSchema,
} as const

export const credentialPublicSchemas = {
  whatsapp: whatsappCredentialPublicSchema,
  messenger: messengerCredentialPublicSchema,
  instagram: instagramCredentialPublicSchema,
  instagramFacebook: instagramFacebookCredentialPublicSchema,
  threads: threadsCredentialPublicSchema,
  google: googleCredentialPublicSchema,
  googleAds: googleAdsCredentialPublicSchema,
  zalo: zaloCredentialPublicSchema,
  giphy: giphyCredentialPublicSchema,
  stripe: stripeCredentialPublicSchema,
  smtp: smtpCredentialPublicSchema,
  paddle: paddleCredentialPublicSchema,
  paypal: paypalCredentialPublicSchema,
  custom_payment: customPaymentCredentialPublicSchema,
  midtrans: midtransCredentialPublicSchema,
  sepay: sepayCredentialPublicSchema,
  tiktok: tiktokCredentialPublicSchema,
  tiktokPublishing: tiktokPublishingCredentialPublicSchema,
  make: makeCredentialPublicSchema,
  ai_openai: aiKeyCredentialPublicSchema,
  ai_gemini: aiKeyCredentialPublicSchema,
  ai_claude: aiKeyCredentialPublicSchema,
  ai_deepseek: aiKeyCredentialPublicSchema,
  ai_openrouter: aiKeyCredentialPublicSchema,
} as const

export type CredentialByType = {
  whatsapp: WhatsappCredential
  messenger: MessengerCredential
  instagram: InstagramCredential
  instagramFacebook: InstagramFacebookCredential
  threads: ThreadsCredential
  google: GoogleCredential
  googleAds: GoogleAdsCredential
  zalo: ZaloCredential
  giphy: GiphyCredential
  stripe: StripeCredential
  smtp: SmtpCredential
  paddle: PaddleCredential
  paypal: PaypalCredential
  custom_payment: CustomPaymentCredential
  midtrans: MidtransCredential
  sepay: SepayCredential
  tiktok: TiktokCredential
  tiktokPublishing: TiktokPublishingCredential
  make: MakeCredential
  ai_openai: AiKeyCredential
  ai_gemini: AiKeyCredential
  ai_claude: AiKeyCredential
  ai_deepseek: AiKeyCredential
  ai_openrouter: AiKeyCredential
}

export type CredentialPublicByType = {
  whatsapp: WhatsappCredentialPublic
  messenger: MessengerCredentialPublic
  instagram: InstagramCredentialPublic
  instagramFacebook: InstagramFacebookCredentialPublic
  threads: ThreadsCredentialPublic
  google: GoogleCredentialPublic
  googleAds: GoogleAdsCredentialPublic
  zalo: ZaloCredentialPublic
  giphy: GiphyCredentialPublic
  stripe: StripeCredentialPublic
  smtp: SmtpCredentialPublic
  paddle: PaddleCredentialPublic
  paypal: PaypalCredentialPublic
  custom_payment: CustomPaymentCredentialPublic
  midtrans: MidtransCredentialPublic
  sepay: SepayCredentialPublic
  tiktok: TiktokCredentialPublic
  tiktokPublishing: TiktokPublishingCredentialPublic
  make: MakeCredentialPublic
  ai_openai: AiKeyCredentialPublic
  ai_gemini: AiKeyCredentialPublic
  ai_claude: AiKeyCredentialPublic
  ai_deepseek: AiKeyCredentialPublic
  ai_openrouter: AiKeyCredentialPublic
}

// ─── Update schemas (credential fields required except deliberate optionals) ─

export const whatsappCredentialUpdateSchema = z.object({
  clientId: z.string().trim().min(1),
  version: z.string().trim().min(1),
  configId: z.string().trim().min(1),
  systemUserId: z.string().trim().min(1),
  businessId: z.string().trim().optional(),
  businessName: z.string().trim().min(1),
  verifyToken: z.string().trim().min(1),
  // Secrets are never sent back to the form, so a blank one keeps the stored
  // value; the action rejects a first save that leaves either blank.
  clientSecret: z.string().trim().optional(),
  systemUserToken: z.string().trim().optional(),
  // Optional so existing admins can keep saving without configuring the
  // dedicated Conversions API connect.
  capiConfigId: z.string().trim().optional(),
})
export type WhatsappCredentialUpdate = z.infer<
  typeof whatsappCredentialUpdateSchema
>

export const messengerCredentialUpdateSchema = z.object({
  clientId: z.string().trim().min(1),
  version: z.string().trim().min(1),
  verifyToken: z.string().trim().min(1),
  clientSecret: z.string().trim().min(1),
  // Optional so existing admins can keep saving without configuring
  // Marketing Messages.
  marketingMessagesConfigId: z.string().trim().optional(),
})
export type MessengerCredentialUpdate = z.infer<
  typeof messengerCredentialUpdateSchema
>

export const instagramCredentialUpdateSchema = z.object({
  clientId: z.string().trim().min(1),
  version: z.string().trim().min(1),
  verifyToken: z.string().trim().min(1),
  clientSecret: z.string().trim().min(1),
  unifiedLoginConfigId: z.string().trim().optional(),
  legacyClientId: z.string().trim().optional(),
  /** Blank keeps the stored value: the form never reads secrets back. */
  legacyClientSecret: z.string().trim().optional(),
})
export type InstagramCredentialUpdate = z.infer<
  typeof instagramCredentialUpdateSchema
>

export const instagramFacebookCredentialUpdateSchema =
  instagramCredentialUpdateSchema.omit({
    unifiedLoginConfigId: true,
    legacyClientId: true,
    legacyClientSecret: true,
  })
export type InstagramFacebookCredentialUpdate = z.infer<
  typeof instagramFacebookCredentialUpdateSchema
>

export const threadsCredentialUpdateSchema = z.object({
  clientId: z.string().trim().min(1),
  version: z.string().trim().min(1),
  verifyToken: z.string().trim().min(1),
  clientSecret: z.string().trim().min(1),
})
export type ThreadsCredentialUpdate = z.infer<
  typeof threadsCredentialUpdateSchema
>

export const googleCredentialUpdateSchema = z.object({
  clientId: z.string().trim().min(1),
  clientSecret: z.string().trim().min(1),
  verifyToken: z.string().trim().min(1),
})
export type GoogleCredentialUpdate = z.infer<
  typeof googleCredentialUpdateSchema
>

// The two secrets are optional on update: a blank client secret keeps the
// stored one (`updateGoogleAdsSettingsAction` rejects it when none is stored
// yet); a blank developer token keeps the stored one too. The token is removed
// only by `clearGoogleAdsDeveloperTokenAction`.
export const googleAdsCredentialUpdateSchema = z.object({
  clientId: z.string().trim().min(1),
  clientSecret: z.string().trim().optional(),
  developerToken: z.string().trim().optional(),
  uploadMethod: googleAdsUploadMethodSchema.optional(),
})
export type GoogleAdsCredentialUpdate = z.infer<
  typeof googleAdsCredentialUpdateSchema
>

export const zaloCredentialUpdateSchema = z.object({
  clientId: z.string().trim().min(1),
  version: z.string().trim().min(1),
  verifyToken: z.string().trim().min(1),
  clientSecret: z.string().trim().min(1),
})
export type ZaloCredentialUpdate = z.infer<typeof zaloCredentialUpdateSchema>

export const giphyCredentialUpdateSchema = z.object({
  apiKey: z.string().trim().optional(),
})
export type GiphyCredentialUpdate = z.infer<typeof giphyCredentialUpdateSchema>

export const stripeCredentialUpdateSchema = z.object({
  publishableKey: z.string().trim().min(1),
  verifyToken: z.string().trim().min(1),
  secretKey: z.string().trim().min(1),
  /**
   * Stripe Connect's OAuth client id; stores connect their account with it.
   * Required: web shop payments are all this credential is for.
   */
  connectClientId: z
    .string()
    .trim()
    .regex(/^ca_[A-Za-z0-9]+$/),
})
export type StripeCredentialUpdate = z.infer<
  typeof stripeCredentialUpdateSchema
>

export const smtpCredentialUpdateSchema = z.object({
  host: z.string().trim().min(1),
  port: z.coerce.number().int().positive(),
  username: z.string().trim().min(1),
  password: z.string().trim().optional(),
  fromEmail: z.string().trim().min(1).email(),
  fromName: z.string().trim().optional(),
})
export type SmtpCredentialUpdate = z.infer<typeof smtpCredentialUpdateSchema>

export const tiktokCredentialUpdateSchema = z.object({
  clientId: z.string().trim().min(1),
  clientSecret: z.string().trim().min(1),
  // A credential serving neither half would connect accounts that receive
  // nothing at all. Omitted means both on, the same as a stored credential
  // without features.
  features: tiktokChannelFeaturesSchema
    .refine((features) => features.messaging || features.comments, {
      path: ["messaging"],
    })
    .default(TIKTOK_DEFAULT_CHANNEL_FEATURES),
})
export type TiktokCredentialUpdate = z.infer<
  typeof tiktokCredentialUpdateSchema
>

export const tiktokPublishingCredentialUpdateSchema = z.object({
  clientId: z.string().trim().min(1),
  clientSecret: z.string().trim().min(1),
})
export type TiktokPublishingCredentialUpdate = z.infer<
  typeof tiktokPublishingCredentialUpdateSchema
>

export const makeCredentialUpdateSchema = z.object({
  inviteUrl: z.string().trim().min(1).url(),
})
export type MakeCredentialUpdate = z.infer<typeof makeCredentialUpdateSchema>

// ─── Encrypted blob shape stored in Credential.value ─────────────────────────

export const credentialEncryptedSchema = z.object({
  v: z.literal(1),
  kid: z.string().optional(),
  iv: z.string(),
  text: z.string(),
  tag: z.string(),
  aad: z.string().optional(),
})
export type CredentialEncrypted = z.infer<typeof credentialEncryptedSchema>

/**
 * AAD strings are part of the stored ciphertext binding to the credential
 * owner. They historically ended in the `PlatformCredential.livemode` flag,
 * which was always `false`. The legacy suffix MUST stay so existing
 * credentials continue to decrypt.
 */
const LEGACY_AAD_SUFFIX = "false"

export const userCredentialAad = (userId: string, type: CredentialType) =>
  `user:${userId}:${type}:${LEGACY_AAD_SUFFIX}`

export const platformCredentialAad = (type: CredentialType) =>
  `platform:${type}:${LEGACY_AAD_SUFFIX}`

export const credentialAadFor = ({
  userId,
  type,
}: {
  userId: string | null
  type: CredentialType
}): string =>
  userId === null
    ? platformCredentialAad(type)
    : userCredentialAad(userId, type)
