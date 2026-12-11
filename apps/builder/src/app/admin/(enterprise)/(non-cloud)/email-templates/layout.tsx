import type { ReactNode } from "react"
import { requireLicenseFeature } from "@/lib/license/require-license-feature"

export default async function AdminEmailTemplatesLayout({
  children,
}: {
  children: ReactNode
}) {
  await requireLicenseFeature("customBranding")
  return children
}
