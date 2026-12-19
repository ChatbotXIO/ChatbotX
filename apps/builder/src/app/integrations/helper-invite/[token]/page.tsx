import { facebookPageHelperAccountService } from "@chatbotx.io/business"
import type { Metadata } from "next"
import { headers } from "next/headers"
import { getTranslations } from "next-intl/server"
import { ConnectLinkShell } from "@/features/connect-links/components/connect-link-shell"
import { checkApiRateLimit } from "@/lib/rate-limit/api-rate-limit"
import { getGuestClientIp } from "@/lib/rate-limit/guest-rate-limit"
import { startHelperInviteAction } from "../actions"

const LANDING_LIMIT = 60

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
}

/**
 * The page an invited person opens, with or without a ChatbotX login (a
 * session grants nothing here). Rendering it never starts a login, so link
 * previews leave the link untouched; only the POSTed button does.
 */
export default async function HelperInvitePage(props: {
  params: Promise<{ token: string }>
}) {
  const { token } = await props.params
  const t = await getTranslations("messenger.commentHelpers.invitePage")

  const { limited } = await checkApiRateLimit({
    scope: "helper-invite-landing-rate-limit",
    key: getGuestClientIp(await headers()),
    limit: LANDING_LIMIT,
  })
  if (limited) {
    return (
      <ConnectLinkShell
        description={t("rateLimitedDescription")}
        title={t("rateLimitedTitle")}
      />
    )
  }

  const found = await facebookPageHelperAccountService.findUsableInvite(token)
  if (!found) {
    return (
      <ConnectLinkShell
        description={t("unusableDescription")}
        title={t("unusableTitle")}
      />
    )
  }

  return (
    <ConnectLinkShell description={t("description")} title={t("title")}>
      <ul className="mt-4 list-disc space-y-1 pl-5 text-left text-sm">
        <li>{t("checkAccount")}</li>
        <li>{t("checkRole")}</li>
        <li>{t("checkNotAdmin")}</li>
      </ul>
      <form action={startHelperInviteAction} className="mt-6">
        <input name="token" type="hidden" value={token} />
        <button
          className="rounded-md bg-primary px-5 py-2.5 font-medium text-primary-foreground"
          type="submit"
        >
          {t("continueButton")}
        </button>
      </form>
    </ConnectLinkShell>
  )
}
