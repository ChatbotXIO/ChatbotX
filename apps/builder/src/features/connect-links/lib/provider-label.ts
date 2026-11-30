import type { IntegrationType } from "@chatbotx.io/database/partials"

/** Brand names are not translated. */
const PROVIDER_LABELS: Partial<Record<IntegrationType, string>> = {
  instagram: "Instagram",
  instagramFacebook: "Instagram",
  tiktok: "TikTok",
  messenger: "Facebook Messenger",
  threads: "Threads",
  zalo: "Zalo",
  whatsapp: "WhatsApp",
}

export const providerLabel = (provider: IntegrationType): string =>
  PROVIDER_LABELS[provider] ??
  `${provider.charAt(0).toUpperCase()}${provider.slice(1)}`
