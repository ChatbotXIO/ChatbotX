import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound, redirect } from "next/navigation"

/** The waiting list is the "Waiting for approval" tab of the Posts page; this old address (notification links) opens it. */
export default async function PendingApprovalPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  return redirect(`/space/${workspaceId}/posts?show=awaiting`)
}
