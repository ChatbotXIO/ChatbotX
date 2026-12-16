import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { resolvePostsPageContext } from "@/features/social-posts/lib/posts-page-context"
import { PageProfileView } from "@/features/social-posts-ai/components/page-profile-view"

export default async function AiProfilePage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<{ destination?: string | string[] }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const { destination } = await props.searchParams
  const { readOnly } = await resolvePostsPageContext(workspaceId)

  return (
    <PageProfileView
      destinationId={typeof destination === "string" ? destination : undefined}
      readOnly={readOnly}
      workspaceId={workspaceId}
    />
  )
}
