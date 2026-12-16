import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import Link from "next/link"
import { getTranslations } from "next-intl/server"
import { SetupCard } from "@/features/social-posts-ai/components/setup-card"

/** No channel account at all: say so; only a super admin gets the way to connect one. */
export async function MessagingAdsEmptyState({
  isSuperAdmin,
  workspaceId,
}: {
  isSuperAdmin: boolean
  workspaceId: string
}) {
  const t = await getTranslations()
  return (
    <SetupCard
      actions={
        isSuperAdmin ? (
          <Link
            className={buttonVariants({ size: "sm", variant: "outline" })}
            href={`/space/${workspaceId}/settings/channels`}
          >
            {t("clickToMessageAds.empty.cta")}
          </Link>
        ) : null
      }
      hint={t("clickToMessageAds.empty.description")}
      title={t("clickToMessageAds.empty.title")}
    />
  )
}
