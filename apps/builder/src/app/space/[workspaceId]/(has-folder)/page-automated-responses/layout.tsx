import type { ReactNode } from "react"
import { FolderStoreProvider } from "@/features/folders/provider/folder-store-context"
import { resolveGuardedWorkspaceId } from "@/lib/auth/require-workspace-permission"

export default async function FolderableLayout({
  children,
  params,
}: {
  children: ReactNode
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = await resolveGuardedWorkspaceId(params, "superAdmin")

  return (
    <FolderStoreProvider
      folderType="outboundAutomatedResponse"
      workspaceId={workspaceId}
    >
      {children}
    </FolderStoreProvider>
  )
}
