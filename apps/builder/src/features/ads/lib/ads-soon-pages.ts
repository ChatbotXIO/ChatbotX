import {
  ImageIcon,
  LayersIcon,
  type LucideIcon,
  UsersRoundIcon,
  ZapIcon,
} from "lucide-react"

/** The Ads features announced in the menu with a "Soon" badge: one shared page each, keyed by its URL segment. The menu takes its label and icon from here. */
export const ADS_SOON_PAGES = {
  campaigns: {
    labelKey: "ads.nav.campaigns",
    descriptionKey: "ads.soon.campaigns",
    icon: LayersIcon,
  },
  creatives: {
    labelKey: "ads.nav.creatives",
    descriptionKey: "ads.soon.creatives",
    icon: ImageIcon,
  },
  audiences: {
    labelKey: "ads.nav.audiences",
    descriptionKey: "ads.soon.audiences",
    icon: UsersRoundIcon,
  },
  "automation-rules": {
    labelKey: "ads.nav.automationRules",
    descriptionKey: "ads.soon.automationRules",
    icon: ZapIcon,
  },
} as const satisfies Record<
  string,
  { labelKey: string; descriptionKey: string; icon: LucideIcon }
>

export type AdsSoonSlug = keyof typeof ADS_SOON_PAGES

export const isAdsSoonSlug = (slug: string): slug is AdsSoonSlug =>
  Object.hasOwn(ADS_SOON_PAGES, slug)
