import type { ReactNode } from "react"
import { resolveGuardedWorkspaceId } from "@/lib/auth/require-workspace-permission"

type LayoutProps = {
  children: ReactNode
  params: Promise<{ workspaceId: string; id: string }>
}

// The parent layout only requires membership (the Meta Business Agent tab is
// visible to every member); every other WhatsApp settings route stays
// super-admin only.
export default async function WhatsappAdminLayout({
  children,
  params,
}: LayoutProps) {
  await resolveGuardedWorkspaceId(params, "superAdmin")
  return children
}
