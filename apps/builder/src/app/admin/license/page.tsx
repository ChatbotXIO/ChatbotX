import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { LicensePanel } from "@/enterprise/features/platform-license/license-panel"
import { getLicenseOverview } from "@/enterprise/features/platform-license/queries"

export default async function AdminLicensePage() {
  const [t, overview] = await Promise.all([
    getTranslations(),
    getLicenseOverview(),
  ])
  if (!overview) {
    notFound()
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="font-bold text-lg sm:text-xl">
          {t("platformAdmin.license.title")}
        </h3>
        <p className="text-muted-foreground text-sm">
          {t("platformAdmin.license.description")}
        </p>
      </div>
      <LicensePanel overview={overview} />
    </div>
  )
}
