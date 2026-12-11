import type { ReactNode } from "react"
import { resolveGuardedWorkspaceId } from "@/lib/auth/require-workspace-permission"
import { requireLicenseFeature } from "@/lib/license/require-license-feature"

export default async function AuditLogsLayout({
  children,
  params,
}: {
  children: ReactNode
  params: Promise<{ workspaceId: string }>
}) {
  await resolveGuardedWorkspaceId(params, "superAdmin")
  await requireLicenseFeature("auditLog")

  return children
}
