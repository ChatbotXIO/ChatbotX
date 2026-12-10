import { socialPostPlanService } from "@chatbotx.io/business"
import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { resolvePostsPageContext } from "@/features/social-posts/lib/posts-page-context"
import { PlanView } from "@/features/social-posts-ai/components/plan-view"

export default async function ContentPlanPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<{ plan?: string | string[] }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const { plan } = await props.searchParams
  const { readOnly, timezone } = await resolvePostsPageContext(workspaceId)
  // The zone the server reads a start date in, so the form's earliest day matches.
  const startTimezone = await socialPostPlanService.startTimezone({
    fallback: timezone,
    workspaceId,
  })

  return (
    <PlanView
      planId={typeof plan === "string" ? plan : undefined}
      readOnly={readOnly}
      timezone={startTimezone}
      workspaceId={workspaceId}
    />
  )
}
