import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AdsPageHeader } from "@/features/ads/components/ads-page-header"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"
import { EditFacebookLeadAdAutomationForm } from "@/features/facebook-lead-ad-automation/components/edit-facebook-lead-ad-automation-form"
import { getFacebookLeadAdAutomation } from "@/features/facebook-lead-ad-automation/queries"
import { withWorkspaceIdAndIdSchema } from "@/features/workspaces/schema/resource"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("facebookLeadAdsAutomation.title") }
}

export default async function EditAdsLeadPage(props: {
  params: Promise<{ workspaceId: string; id: string }>
}) {
  const { data } = withWorkspaceIdAndIdSchema.safeParse(await props.params)
  if (!data) {
    notFound()
  }
  const { workspaceId, id } = data
  await requireAdsPage(workspaceId, "leads")

  const automation = await getFacebookLeadAdAutomation(workspaceId, id)

  return (
    <>
      <AdsPageHeader title={automation.name} />
      <EditFacebookLeadAdAutomationForm
        initialData={{
          id: automation.id,
          name: automation.name,
          pageName: automation.pageName,
          formId: automation.formId,
          formName: automation.formName,
          fieldMapping: automation.fieldMapping,
        }}
        workspaceId={workspaceId}
      />
    </>
  )
}
