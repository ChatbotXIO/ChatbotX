import type { IntegrationType } from "@chatbotx.io/database/partials"
import { useTranslations } from "next-intl"
import { providerLabel } from "./provider-label"

/** Channels whose name is a description, not just a brand, so it is translated. */
const DESCRIBED_LABEL_KEYS: Partial<
  Record<IntegrationType, "providerInstagramFacebook">
> = {
  instagramFacebook: "providerInstagramFacebook",
}

/** The name a person sees for a channel on a connect link: the hosted page and the Settings dialog say the same thing. */
export const useConnectLinkProviderLabel = () => {
  const t = useTranslations("connectLinkBundlePage")
  return (provider: IntegrationType): string => {
    const key = DESCRIBED_LABEL_KEYS[provider]
    return key ? t(key) : providerLabel(provider)
  }
}
