import { z } from "zod"

export const integrationTypes = z.enum([
  "activeCampaign",
  "api",
  "chatbotx",
  "claude",
  "deepseek",
  "drip",
  "elevenlabs",
  "facebookAds",
  "gemini",
  "getResponse",
  "klaviyo",
  "leadConnector",
  "googleAds",
  "googleCalendar",
  "googleSheets",
  "instagram",
  "instagramFacebook",
  "line",
  "threads",
  "mailchimp",
  "mailerLite",
  "metaCatalog",
  "messenger",
  "moosend",
  "muse",
  "openai",
  "openaiCompatible",
  "openrouter",
  "outlookCalendar",
  "seedance",
  "sendGrid",
  "sms",
  "smtp",
  "telegram",
  "voice",
  "tiktok",
  "tiktokAds",
  "tiktokPersonal",
  "webchat",
  "whatsapp",
  "zalo",
  "zaloPersonal",
])
export type IntegrationType = z.infer<typeof integrationTypes>

// Facebook/Instagram user who authorized the channel connection. `avatar` is a
// storage path (uploaded copy of the provider's profile picture), not the
// provider URL.
export const integrationUserInfoSchema = z.object({
  userId: z.string().min(1),
  userName: z.string(),
  userAccessToken: z.string().min(1),
  avatar: z.string().optional(),
})
export type IntegrationUserInfo = z.infer<typeof integrationUserInfoSchema>
