import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { resolvePostsPageContext } from "@/features/social-posts/lib/posts-page-context"
import { AiSeriesView } from "@/features/social-posts-ai/components/ai-series-view"

export default async function AiSeriesPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const { readOnly, timezone } = await resolvePostsPageContext(workspaceId)

  return (
    <AiSeriesView
      readOnly={readOnly}
      timezone={timezone}
      workspaceId={workspaceId}
    />
  )
}
