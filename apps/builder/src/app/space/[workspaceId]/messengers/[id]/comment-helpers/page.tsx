import { notFound } from "next/navigation"
import { CommentHelpersPanel } from "@/features/integration-messenger/comment-helpers/components/comment-helpers-panel"
import { commentHelperOperations } from "@/features/integration-messenger/comment-helpers/lib/operations"
import {
  COMMENT_HELPER_RESULT_PARAM,
  commentHelperConnectPath,
} from "@/features/integration-messenger/comment-helpers/lib/paths"
import { withWorkspaceIdAndIdSchema } from "@/features/workspaces/schema/resource"

export default async function MessengerCommentHelpersPage(props: {
  params: Promise<{ workspaceId: string; id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { data } = withWorkspaceIdAndIdSchema.safeParse(await props.params)
  if (!data) {
    return notFound()
  }
  const { workspaceId, id } = data

  let overview: Awaited<ReturnType<typeof commentHelperOperations.get>>
  try {
    overview = await commentHelperOperations.get({
      workspaceId,
      channelId: id,
    })
  } catch {
    return notFound()
  }

  const result = (await props.searchParams)[COMMENT_HELPER_RESULT_PARAM]

  return (
    <CommentHelpersPanel
      channelId={id}
      connectPath={commentHelperConnectPath(workspaceId, id)}
      connectResult={typeof result === "string" ? result : undefined}
      overview={overview}
      workspaceId={workspaceId}
    />
  )
}
