import type { ReactNode } from "react"
import { requireLicenseFeature } from "@/lib/license/require-license-feature"

/** Branding and email templates both need the `customBranding` license feature. */
export default async function AdminCustomBrandingLayout({
  children,
}: {
  children: ReactNode
}) {
  await requireLicenseFeature("customBranding")
  return children
}
