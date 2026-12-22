import { inboxService, integrationWebchatService } from "@chatbotx.io/business"
import { notFound } from "next/navigation"
import { Suspense } from "react"
import { UpdateWebchatForm } from "@/features/integration-webchat/components/update-webchat-form"
import { LockedEditorGuard } from "@/features/templates/components/locked-editor-guard"
import { withWorkspaceIdAndIdSchema } from "@/features/workspaces/schema/resource"
import { requireWorkspacePermission } from "@/lib/auth/require-workspace-permission"

export default async function WebchatEditPage({
  params,
}: {
  params: Promise<{ workspaceId: string; id: string }>
}) {
  const { data } = withWorkspaceIdAndIdSchema.safeParse(await params)
  if (!data) {
    return notFound()
  }
  await requireWorkspacePermission(data.workspaceId, "superAdmin")

  const { auth: _auth, ...integrationWebchat } =
    await integrationWebchatService.findByIdForWorkspace({
      id: data.id,
      workspaceId: data.workspaceId,
    })
  const inbox = await inboxService.find({
    where: { id: integrationWebchat.inboxId, workspaceId: data.workspaceId },
  })

  return (
    <Suspense fallback={<div>Loading...</div>}>
      <LockedEditorGuard
        resourceId={data.id}
        resourceKind="integrationWebchat"
        workspaceId={data.workspaceId}
      >
        <UpdateWebchatForm
          integrationWebchat={integrationWebchat}
          markReadOnOutbound={inbox?.markReadOnOutbound ?? false}
        />
      </LockedEditorGuard>
    </Suspense>
  )
}
