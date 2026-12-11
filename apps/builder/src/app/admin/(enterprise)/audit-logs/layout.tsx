import type { ReactNode } from "react"
import { requireLicenseFeature } from "@/lib/license/require-license-feature"

export default async function PlatformAuditLogsLayout({
  children,
}: {
  children: ReactNode
}) {
  await requireLicenseFeature("auditLog")
  return children
}
