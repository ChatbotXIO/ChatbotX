import { isWorkspaceScheduledForDeletion } from "@chatbotx.io/business"
import type { ReactNode } from "react"
import { resolveGuardedWorkspaceId } from "@/lib/auth/require-workspace-permission"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"
import { SettingsTab } from "./tab"

type LayoutSettingProps = {
  children: ReactNode
  params: Promise<{ workspaceId: string }>
}

export default async function SettingLayout({
  children,
  params,
}: LayoutSettingProps) {
  // A member without admin rights is told so (403), not shown a 404.
  const workspaceId = await resolveGuardedWorkspaceId(params, "superAdmin", {
    denied: "forbidden",
  })
  const result = await getCurrentUserAndTargetWorkspace(workspaceId)
  const scheduledForDeletion = result?.targetWorkspace
    ? isWorkspaceScheduledForDeletion(result.targetWorkspace)
    : false

  return (
    <>
      <SettingsTab scheduledForDeletion={scheduledForDeletion} />
      <div>{children}</div>
    </>
  )
}
