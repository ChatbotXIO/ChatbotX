import type { LicenseNotice } from "@chatbotx.io/business/license/deployment"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { AlertTriangleIcon } from "lucide-react"
import Link from "next/link"
import { getFormatter, getTranslations } from "next-intl/server"

/**
 * License notices for platform admins, shown at the top of `/admin`. Rendered
 * only by the admin layout, which is gated to platform admins, so workspace
 * users never see it.
 */
export async function LicenseNoticeBanner({
  notices,
}: {
  notices: LicenseNotice[]
}) {
  if (notices.length === 0) {
    return null
  }
  const [t, format] = await Promise.all([getTranslations(), getFormatter()])
  const date = (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: "medium" })

  const messageOf = (notice: LicenseNotice): string => {
    switch (notice.kind) {
      case "expiring":
        return t("platformAdmin.licenseNotices.expiring", {
          endsAt: date(notice.licenseEndsAt),
          graceEndsAt: date(notice.graceEndsAt),
        })
      case "grace":
        return t("platformAdmin.licenseNotices.grace", {
          graceEndsAt: date(notice.graceEndsAt),
        })
      case "expired":
        return t("platformAdmin.licenseNotices.expired")
      case "refreshFailing":
        return t("platformAdmin.licenseNotices.refreshFailing", {
          since: date(notice.failingSince),
        })
      case "limitWarn":
      case "limitBlocked":
        return t(`platformAdmin.licenseNotices.${notice.kind}`, {
          metric: t(`platformAdmin.license.metrics.${notice.metric}`),
          used: notice.used,
          limit: notice.limit ?? "—",
        })
      default: {
        // A new notice kind must get its own message above.
        const unhandled: never = notice
        return (unhandled as LicenseNotice).kind
      }
    }
  }

  return (
    <div className="mb-4 flex flex-col gap-2">
      {notices.map((notice) => (
        <Alert
          key={notice.dedupeKey}
          variant={notice.severity === "critical" ? "destructive" : "warning"}
        >
          <AlertTriangleIcon />
          <AlertDescription className="flex flex-wrap items-center gap-x-2">
            <span>{messageOf(notice)}</span>
            <Link className="underline" href="/admin/license">
              {t("platformAdmin.licenseNotices.manage")}
            </Link>
          </AlertDescription>
        </Alert>
      ))}
    </div>
  )
}
