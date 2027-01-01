"use client"

import type {
  HiddenFeature,
  WorkspaceMemberPermissions,
} from "@chatbotx.io/database/partials"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  SiFacebook,
  SiInstagram,
  SiThreads,
  SiTiktok,
} from "@icons-pack/react-simple-icons"
import {
  BotIcon,
  CalendarIcon,
  CardSimIcon,
  CircleQuestionMarkIcon,
  CopyIcon,
  Gamepad2Icon,
  ImagesIcon,
  LayoutTemplateIcon,
  LinkIcon,
  MapIcon,
  MegaphoneIcon,
  QrCodeIcon,
  TicketPercentIcon,
  TrophyIcon,
  UserCheck2Icon,
  Wand2Icon,
} from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useCallback, useMemo } from "react"
import { isAdsFeatureHidden } from "@/features/ads/lib/ads-menu"
import { buildMessagingAdsToolPath } from "@/features/ads-campaign/lib/tool-path"
import { useWorkspaceId } from "@/hooks/routing"
import {
  hasWorkspacePermission,
  type WorkspacePermissionKey,
} from "@/lib/auth/permission-routes"

// The one catalogue behind the Tools page, the Comments channel tabs
// (`channelLabelKey` entries are tabs there, not Tools cards) and the contact
// panel's touchpoint labels and links.
export const TOOLS_CONFIG = [
  {
    id: "facebook-comment",
    labelKey: "facebookCommentAutomation.title",
    descriptionKey: "facebookCommentAutomation.description",
    icon: SiFacebook,
    channelLabelKey: "fields.facebook.label",
    getLink: (id: string) => `/space/${id}/fb-comments`,
  },
  {
    id: "facebook-lead-ads",
    labelKey: "facebookLeadAdsAutomation.title",
    descriptionKey: "facebookLeadAdsAutomation.description",
    icon: SiFacebook,
    hiddenBy: "ads.meta" satisfies HiddenFeature,
    getLink: (id: string) => `/space/${id}/ads/leads`,
  },
  {
    id: "facebook-marketing-messages",
    labelKey: "facebookMarketingMessages.title",
    descriptionKey: "facebookMarketingMessages.description",
    icon: SiFacebook,
    getLink: (id: string) => `/space/${id}/fb-marketing-messages`,
  },
  {
    id: "click-to-message-ads",
    labelKey: "clickToMessageAds.title",
    descriptionKey: "clickToMessageAds.description",
    icon: MegaphoneIcon,
    permission: "ads",
    hiddenBy: "ads.meta" satisfies HiddenFeature,
    getLink: (id: string) => buildMessagingAdsToolPath({ workspaceId: id }),
  },
  {
    id: "instagram-comment",
    labelKey: "instagramCommentAutomation.title",
    descriptionKey: "instagramCommentAutomation.description",
    icon: SiInstagram,
    channelLabelKey: "fields.instagram.label",
    getLink: (id: string) => `/space/${id}/ig-comments`,
  },
  {
    id: "instagram-story",
    labelKey: "instagramStoryAutomation.title",
    descriptionKey: "instagramStoryAutomation.description",
    icon: SiInstagram,
    getLink: (id: string) => `/space/${id}/ig-stories`,
  },
  {
    id: "threads-comment",
    labelKey: "threadsCommentAutomation.title",
    descriptionKey: "threadsCommentAutomation.description",
    icon: SiThreads,
    channelLabelKey: "fields.threads.label",
    getLink: (id: string) => `/space/${id}/threads-comments`,
  },
  {
    id: "tiktok-comment",
    labelKey: "tiktokCommentAutomation.title",
    descriptionKey: "tiktokCommentAutomation.description",
    icon: SiTiktok,
    channelLabelKey: "fields.tiktok.label",
    getLink: (id: string) => `/space/${id}/tiktok-comments`,
  },
  {
    id: "reflinks",
    labelKey: "reflinks.title",
    descriptionKey: "reflinks.description",
    icon: LinkIcon,
    getLink: (id: string) => `/space/${id}/reflinks`,
  },
  {
    id: "magic-links",
    labelKey: "magicLinks.title",
    descriptionKey: "magicLinks.description",
    icon: Wand2Icon,
    getLink: (id: string) => `/space/${id}/magic-links`,
  },
  {
    id: "qr-code",
    labelKey: "qrCodeGenerator.title",
    descriptionKey: "qrCodeGenerator.description",
    icon: QrCodeIcon,
    getLink: (id: string) => `/space/${id}/qr-codes`,
  },
  {
    id: "dynamic-image",
    labelKey: "dynamicImages.title",
    descriptionKey: "dynamicImages.description",
    icon: ImagesIcon,
    getLink: (id: string) => `/space/${id}/dynamic-images`,
  },
  {
    id: "templates",
    labelKey: "templates.title",
    descriptionKey: "templates.description",
    icon: CopyIcon,
    getLink: (id: string) => `/space/${id}/templates`,
  },
  {
    id: "appointment",
    labelKey: "appointmentScheduling.title",
    descriptionKey: "appointmentScheduling.description",
    icon: CalendarIcon,
    getLink: (id: string) => `/space/${id}/appointment-calendars`,
  },
  {
    id: "questionnaires",
    labelKey: "questionnaires.title",
    descriptionKey: "questionnaires.description",
    icon: CircleQuestionMarkIcon,
    getLink: (id: string) => `/space/${id}/questionnaires`,
  },
  {
    id: "ecommerce",
    labelKey: "ecommerce.title",
    descriptionKey: "ecommerce.description",
    icon: CardSimIcon,
    getLink: (id: string) => `/space/${id}/products`,
  },
  {
    id: "coupons",
    labelKey: "coupons.title",
    descriptionKey: "coupons.description",
    icon: TicketPercentIcon,
    getLink: (id: string) => `/space/${id}/topic-coupons`,
  },
  {
    id: "minigames",
    labelKey: "minigames.title",
    descriptionKey: "minigames.description",
    icon: Gamepad2Icon,
    getLink: (id: string) => `/space/${id}/minigames`,
  },
  {
    id: "leaderboards",
    labelKey: "leaderboards.title",
    descriptionKey: "leaderboards.description",
    icon: TrophyIcon,
    getLink: (id: string) => `/space/${id}/leaderboards`,
  },
  {
    id: "mini-apps",
    labelKey: "miniApps.title",
    descriptionKey: "miniApps.description",
    icon: LayoutTemplateIcon,
    getLink: (id: string) => `/space/${id}/mini-apps`,
  },
  // {
  //   id: "webhooks",
  //   labelKey: "webhooks.title",
  //   descriptionKey: "webhooks.description",
  //   icon: UsersIcon,
  //   getLink: (id: string) => `/space/${id}/webhooks`,
  // },
  {
    id: "bot-simulator",
    labelKey: "botSimulator.title",
    descriptionKey: "botSimulator.description",
    icon: BotIcon,
    getLink: (id: string) => `/space/${id}/bot-simulator`,
  },
  {
    id: "decision-profiles",
    labelKey: "decision.title",
    descriptionKey: "decision.toolDescription",
    icon: BotIcon,
    permission: "superAdmin",
    getLink: (id: string) => `/space/${id}/tools/decision-profiles`,
  },
  {
    id: "places-near-me",
    labelKey: "placesNearMe.title",
    descriptionKey: "placesNearMe.description",
    icon: MapIcon,
    getLink: (id: string) => `/space/${id}/places-near-me`,
  },
  {
    id: "poll-manager",
    labelKey: "pollManager.title",
    descriptionKey: "pollManager.description",
    icon: UserCheck2Icon,
    getLink: (id: string) => `/space/${id}/polls`,
  },
] as const

type ToolsListProps = {
  /**
   * The current member's permissions — may be a partial object (the jsonb
   * column defaults to `{}`), which `hasWorkspacePermission` treats as
   * fail-closed, exactly like the sidebar's nav filtering (`app-sidebar.tsx`).
   */
  permissions: WorkspaceMemberPermissions
  /**
   * Whether the signed-in user is on the preview allowlist
   * (`lib/workspace/preview-channels.ts`) and may see cards for channels still
   * awaiting provider approval. Defaults to `false` so a call site that
   * forgets to resolve it hides those cards rather than leaking them.
   */
  canSeePreviewTools?: boolean
  /** White-label features the tenant hides (`Tenant.hiddenFeatures`); a card whose `hiddenBy` is hidden is not offered, since its page 404s. */
  hiddenFeatures?: ReadonlySet<HiddenFeature>
}

/**
 * A config entry declares the permission that gates its card (`superAdmin` or
 * `ads`); entries without one are visible to everyone who can open the Tools
 * page. Reuses the app-wide `hasWorkspacePermission` check rather than a local
 * visibility table so a future gated card only needs a `permission` field, and
 * an unknown flag hides the card instead of leaking it.
 */
export function canShowTool(
  permission: WorkspacePermissionKey | undefined,
  permissions: WorkspaceMemberPermissions,
): boolean {
  return !permission || hasWorkspacePermission(permissions, permission)
}

/**
 * A card flagged `previewOnly` belongs to a channel whose provider approval is
 * still pending (today: Threads) — it stays hidden until the signed-in user is
 * on the preview allowlist, independently of workspace permissions.
 */
export function canShowPreviewTool(
  previewOnly: boolean,
  canSeePreviewTools: boolean,
): boolean {
  return !previewOnly || canSeePreviewTools
}

const NO_HIDDEN_FEATURES: ReadonlySet<HiddenFeature> = new Set()

export const ToolsList = ({
  permissions,
  canSeePreviewTools = false,
  hiddenFeatures = NO_HIDDEN_FEATURES,
}: ToolsListProps) => {
  const workspaceId = useWorkspaceId()
  const t = useTranslations()
  const router = useRouter()

  const tools = useMemo(
    () =>
      TOOLS_CONFIG.filter((config) => {
        const permission =
          "permission" in config ? config.permission : undefined
        const previewOnly =
          "previewOnly" in config ? Boolean(config.previewOnly) : false
        const hiddenBy = "hiddenBy" in config ? config.hiddenBy : undefined
        return (
          !("channelLabelKey" in config) &&
          canShowTool(permission, permissions) &&
          canShowPreviewTool(previewOnly, canSeePreviewTools) &&
          !(hiddenBy && isAdsFeatureHidden(hiddenFeatures, hiddenBy))
        )
      }).map((config) => ({
        id: config.id,
        label: t(config.labelKey),
        description: t(config.descriptionKey),
        icon: config.icon,
        beta: "beta" in config ? Boolean(config.beta) : false,
        link:
          "getLink" in config && config.getLink
            ? config.getLink(workspaceId.toString())
            : undefined,
      })),
    [t, workspaceId, permissions, canSeePreviewTools, hiddenFeatures],
  )

  const handleCardClick = useCallback(
    (link: string | undefined) => {
      if (link) {
        router.push(link)
      }
    },
    [router],
  )

  const handleCardKeyDown = useCallback(
    (link: string | undefined, e: React.KeyboardEvent) => {
      if (!link) {
        return
      }
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault()
        router.push(link)
      }
    },
    [router],
  )

  return (
    <div className="grid w-auto grid-cols-[repeat(auto-fit,minmax(200px,350px))] justify-center gap-4">
      {tools.map((tool) => {
        const isDisabled = !tool.link
        return (
          <Card
            aria-disabled={isDisabled}
            aria-label={tool.link ? tool.label : undefined}
            className={cn(
              tool.link && "cursor-pointer hover:shadow-md",
              isDisabled &&
                "pointer-events-none cursor-not-allowed opacity-60 grayscale",
            )}
            key={tool.id}
            onClick={() => handleCardClick(tool.link)}
            onKeyDown={(e) => handleCardKeyDown(tool.link, e)}
            role={tool.link ? "button" : undefined}
            tabIndex={tool.link ? 0 : undefined}
          >
            <CardContent className="flex flex-col gap-4">
              <div className="flex items-center justify-center">
                <tool.icon className="text-primary" size={30} />
              </div>
              <div className="text-center">
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <h3 className="font-semibold">{tool.label}</h3>
                  {tool.beta ? (
                    <Badge className="uppercase" variant="secondary">
                      {t("tools.beta")}
                    </Badge>
                  ) : null}
                </div>
                <p className="text-muted-foreground text-sm">
                  {tool.description}
                </p>
              </div>
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}
