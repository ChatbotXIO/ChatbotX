import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"

export type AdsLevel = "campaign" | "adSet" | "ad"

const NOUN_KEYS = {
  campaign: "ads.attributed.nouns.campaign",
  adSet: "ads.attributed.nouns.adSet",
  adGroup: "ads.attributed.nouns.adGroup",
  ad: "ads.attributed.nouns.ad",
} as const

/** The translation key of the word for one report level (plural by `{count}`): Google calls an ad set an ad group. */
export function levelNounKey(
  level: AdsLevel,
  network: ContactActivityAdProvider | null,
): (typeof NOUN_KEYS)[keyof typeof NOUN_KEYS] {
  return level === "adSet" && network === "google"
    ? NOUN_KEYS.adGroup
    : NOUN_KEYS[level]
}
