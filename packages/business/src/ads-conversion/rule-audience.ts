// Published as `@chatbotx.io/business/ads-conversion/rule-audience` for the rule
// dialog: keep it browser-safe (no repositories, no DB client).
import {
  type AdsConversionChannel,
  type AdsConversionRuleAudience,
  adsConversionRuleAudienceValues,
} from "@chatbotx.io/database/schema"
import { capiEventRequiresCtwaClid } from "../meta-conversions/channel-policy"
import type { MetaConversionsChannel } from "../meta-conversions/schema"

const adAttributedOnly: ReadonlySet<AdsConversionRuleAudience> = new Set([
  "adAttributed",
])
const anyAudience: ReadonlySet<AdsConversionRuleAudience> = new Set(
  adsConversionRuleAudienceValues,
)

/** A channel whose events need the ad click id can only report ad customers. */
const messagingAudiences = (channel: MetaConversionsChannel) =>
  capiEventRequiresCtwaClid(channel, "business_messaging")
    ? adAttributedOnly
    : anyAudience

/** Who a rule of each channel can send for. `facebook` (lead ads) is no inbox: ad leads only. */
export const supportedAudiencesByChannel: Record<
  AdsConversionChannel,
  ReadonlySet<AdsConversionRuleAudience>
> = {
  whatsapp: messagingAudiences("whatsapp"),
  facebook: adAttributedOnly,
  messenger: messagingAudiences("messenger"),
  instagram: messagingAudiences("instagram"),
}
