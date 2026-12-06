import type { Metadata } from "next"
import { getTranslations } from "next-intl/server"
import { ConnectLinkShell } from "@/features/connect-links/components/connect-link-shell"
import { readConnectLinkCookie } from "@/features/connect-links/lib/link-cookie"
import { providerLabel } from "@/features/connect-links/lib/provider-label"
import { resolveConnectLinkStateForBrowser } from "@/features/connect-links/lib/resolve-link-state"
import { terminalCopy } from "@/features/connect-links/lib/terminal-copy"
import { ConnectSessionAutoRefresh } from "../../connect/[sessionId]/auto-refresh"
import { selectConnectLinkTargetAction } from "../actions"

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
}

const SELECT_ERROR_KEYS = {
  limitReached: "errorLimitReached",
  duplicated: "errorDuplicated",
  unavailable: "errorUnavailable",
  providerRejected: "errorProviderRejected",
  internal: "errorInternal",
} as const

const selectErrorKey = (error: string) =>
  SELECT_ERROR_KEYS[error as keyof typeof SELECT_ERROR_KEYS] ?? "startFailed"

type Props = {
  searchParams: Promise<{ connect_error?: string; error?: string }>
}

/**
 * Where the provider sends the browser back. The httpOnly cookie set when the
 * person started the link authorizes this page; the session id alone does not.
 */
export default async function ConnectLinkContinuePage(props: Props) {
  const { connect_error: connectError, error } = await props.searchParams
  const t = await getTranslations("connectLinkPage")
  const cookie = await readConnectLinkCookie()
  if (!cookie) {
    return (
      <ConnectLinkShell
        description={t("invalidDescription")}
        title={t("invalidTitle")}
      />
    )
  }

  const state = await resolveConnectLinkStateForBrowser(cookie)
  switch (state.kind) {
    case "selecting": {
      const provider = providerLabel(state.link.provider)
      return (
        <ConnectLinkShell
          description={t("pickDescription", { provider })}
          title={t("pickTitle", { provider })}
        >
          {error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {t(selectErrorKey(error))}
            </p>
          ) : null}
          <ul className="mt-6 space-y-2">
            {state.targets.map((target) => (
              <li key={target.id}>
                <form action={selectConnectLinkTargetAction}>
                  <input name="targetId" type="hidden" value={target.id} />
                  <button
                    className="w-full rounded-md border px-4 py-3 text-left font-medium hover:bg-accent"
                    type="submit"
                  >
                    {target.name}
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </ConnectLinkShell>
      )
    }
    case "processing":
      return (
        <ConnectLinkShell
          description={t("processingDescription")}
          title={t("processingTitle")}
        >
          <ConnectSessionAutoRefresh />
        </ConnectLinkShell>
      )
    case "ready":
    case "failed": {
      const missingScope = connectError === "scope_missing"
      return (
        <ConnectLinkShell
          description={t(
            missingScope ? "scopeMissingDescription" : "failedDescription",
          )}
          title={t(missingScope ? "scopeMissingTitle" : "failedTitle")}
        >
          {error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {t(selectErrorKey(error))}
            </p>
          ) : null}
        </ConnectLinkShell>
      )
    }
    default: {
      const copy = terminalCopy(
        t,
        state.kind === "connected" ||
          state.kind === "revoked" ||
          state.kind === "expired"
          ? state.kind
          : "invalid",
      )
      return (
        <ConnectLinkShell description={copy.description} title={copy.title} />
      )
    }
  }
}
