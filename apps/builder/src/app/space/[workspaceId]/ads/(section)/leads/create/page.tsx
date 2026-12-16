import { getIdFromParams } from "@chatbotx.io/utils"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AdsPageHeader } from "@/features/ads/components/ads-page-header"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"
import { CreateFacebookLeadAdAutomationForm } from "@/features/facebook-lead-ad-automation/components/create-facebook-lead-ad-automation"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("facebookLeadAdsAutomation.create") }
}

export default async function CreateAdsLeadPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  await requireAdsPage(workspaceId, "leads")

  const t = await getTranslations()
  return (
    <>
      <AdsPageHeader title={t("facebookLeadAdsAutomation.create")} />
      <CreateFacebookLeadAdAutomationForm workspaceId={workspaceId} />
    </>
  )
}
