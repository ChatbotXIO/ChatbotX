import type {
  CredentialNotice,
  CredentialTypeWithNotice,
} from "@chatbotx.io/database/partials"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { AlertTriangleIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { providerLabel } from "@/features/connect-links/lib/provider-label"

/** The message key of the field a `reenterWebhookSecret` notice asks the admin to fill. */
const WEBHOOK_SECRET_LABEL_KEYS: Record<CredentialTypeWithNotice, string> = {
  zalo: "fields.oaSecretKey.label",
}

/**
 * One alert on the credentials page with one line per notice, for any
 * credential type that has a notice rule. Renders nothing when no credential
 * has a notice.
 */
export function CredentialNotices({
  notices,
}: {
  notices: { type: CredentialTypeWithNotice; notice: CredentialNotice | null }[]
}) {
  const t = useTranslations()
  const lineOf = (type: CredentialTypeWithNotice, notice: CredentialNotice) => {
    switch (notice) {
      case "reenterWebhookSecret":
        return t(`platformCredentials.notices.${notice}`, {
          name: providerLabel(type),
          field: t(WEBHOOK_SECRET_LABEL_KEYS[type]),
        })
      default: {
        // A new notice kind must get its own message above.
        const unhandled: never = notice
        return unhandled
      }
    }
  }
  const lines = notices.flatMap(({ type, notice }) =>
    notice ? [{ type, text: lineOf(type, notice) }] : [],
  )

  if (lines.length === 0) {
    return null
  }

  return (
    <Alert className="mb-4" variant="warning">
      <AlertTriangleIcon />
      <AlertDescription className="flex flex-col gap-1">
        {lines.map(({ type, text }) => (
          <span key={type}>{text}</span>
        ))}
      </AlertDescription>
    </Alert>
  )
}
