import type { Metadata } from "next"
import { getTranslations } from "next-intl/server"
import { ConnectLinkShell } from "@/features/connect-links/components/connect-link-shell"

export const metadata: Metadata = {
  robots: { index: false, follow: false },
}

type Translate = Awaited<
  ReturnType<typeof getTranslations<"messenger.commentHelpers">>
>

/** Each outcome written out in full, so the i18n check can verify every key. */
const outcomeMessage = (
  t: Translate,
  outcome: string | undefined,
): { title: string; description: string } => {
  const failedTitle = t("invitePage.failedTitle")
  switch (outcome) {
    case "connected":
      return {
        title: t("invitePage.connectedTitle"),
        description: t("invitePage.connectedDescription"),
      }
    case "cancelled":
      return {
        title: t("invitePage.cancelledTitle"),
        description: t("invitePage.cancelledDescription"),
      }
    case "sessionExpired":
      return {
        title: failedTitle,
        description: t("connectResult.sessionExpired"),
      }
    case "notPageMember":
      return {
        title: failedTitle,
        description: t("connectResult.notPageMember"),
      }
    case "missingPageTask":
      return {
        title: failedTitle,
        description: t("connectResult.missingPageTask"),
      }
    case "helperAccountLimitReached":
      return {
        title: failedTitle,
        description: t("connectResult.helperAccountLimitReached"),
      }
    case "helperIsPageAdmin":
      return {
        title: failedTitle,
        description: t("connectResult.helperIsPageAdmin"),
      }
    case "helperInviteUnusable":
      return {
        title: t("invitePage.unusableTitle"),
        description: t("invitePage.unusableDescription"),
      }
    case "workspaceLocked":
      return {
        title: failedTitle,
        description: t("connectResult.workspaceLocked"),
      }
    case "rateLimited":
      return {
        title: t("invitePage.rateLimitedTitle"),
        description: t("invitePage.rateLimitedDescription"),
      }
    default:
      return { title: failedTitle, description: t("connectResult.failed") }
  }
}

/** Where an invite login ends: tells the invited person how it went. */
export default async function HelperInviteResultPage(props: {
  searchParams: Promise<{ helperConnect?: string }>
}) {
  const { helperConnect } = await props.searchParams
  const t = await getTranslations("messenger.commentHelpers")
  const { title, description } = outcomeMessage(t, helperConnect)
  return <ConnectLinkShell description={description} title={title} />
}
