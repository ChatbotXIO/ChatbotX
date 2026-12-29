import { connectSessionService } from "@chatbotx.io/business/connect-session"
import type { Metadata } from "next"
import { getTranslations } from "next-intl/server"
import { ConnectSessionAutoRefresh } from "./auto-refresh"
import { resolveConnectSessionMessageKind } from "./resolve-message"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("connectSessionPage")
  return { title: t("metadataTitle") }
}

type ConnectSessionPageProps = {
  params: Promise<{ sessionId: string }>
  searchParams: Promise<{ connect_error?: string | string[] }>
}

/**
 * Neutral completion page for an OAuth `ConnectSession` started via the
 * public/private connect API (`POST /v1/connections`,
 * `POST /v1/connections/{id}/reconnect`) with no `redirectUrl` (or one that
 * failed `sanitizeOptionalReturnUrl`). No builder login is required: the
 * person completing an API/MCP-started connect is never necessarily a
 * builder user or a member of the workspace that started it — `sessionId`
 * is a time-ordered snowflake, an identifier rather than a capability
 * token (see `ConnectSessionService.findById`), so this page intentionally
 * reveals nothing beyond coarse status (`kind`) for it.
 *
 * This page never lets the visitor pick a target for a multi-account
 * provider — that is the API/MCP caller's own job, via their own
 * `POST /v1/connect-sessions/{id}/targets` call once they observe
 * `awaiting_selection` through their own polling. This page only reports
 * status and auto-refreshes while the session is still in flight.
 *
 * WhatsApp's embedded-signup popup is NOT hosted here — WhatsApp's connect
 * flow creates workspaces and manages its own `WhatsappSignupSession`
 * outside the Connection domain and is out of scope for this page.
 */
export default async function ConnectSessionPage(
  props: ConnectSessionPageProps,
) {
  const { sessionId } = await props.params
  const { connect_error: connectError } = await props.searchParams
  const t = await getTranslations("connectSessionPage")
  const session = await connectSessionService.findById(sessionId)
  const kind = resolveConnectSessionMessageKind(
    session?.status ?? null,
    // A repeated parameter is ignored rather than guessed at.
    typeof connectError === "string" ? connectError : null,
  )

  return (
    <ConnectSessionMessage
      description={t(`${kind}Description`)}
      title={t(`${kind}Title`)}
    >
      {kind === "processing" && <ConnectSessionAutoRefresh />}
    </ConnectSessionMessage>
  )
}

function ConnectSessionMessage({
  title,
  description,
  children,
}: {
  title: string
  description: string
  children?: React.ReactNode
}) {
  return (
    <div className="flex h-screen w-screen items-center justify-center">
      <div className="max-w-sm text-center">
        <h1 className="font-semibold text-xl">{title}</h1>
        <p className="mt-2 text-muted-foreground">{description}</p>
        {children}
      </div>
    </div>
  )
}
