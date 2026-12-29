import type { ConnectSessionTarget } from "@chatbotx.io/database/partials"
import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AutoSubmitTargetForm } from "@/features/connect-links/components/auto-submit-target-form"
import { ConnectLinkShell } from "@/features/connect-links/components/connect-link-shell"
import { StartAgainLink } from "@/features/connect-links/components/start-again-link"
import { readConnectLinkCookie } from "@/features/connect-links/lib/link-cookie"
import { providerLabel } from "@/features/connect-links/lib/provider-label"
import { resolveBundleContinue } from "@/features/connect-links/lib/resolve-bundle-continue"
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

/** Why an account in the list cannot be connected with this link. */
const unselectableReasonKey = (target: ConnectSessionTarget) => {
  if (target.alreadyConnected === "this_workspace") {
    return "targetConnectedHere"
  }
  if (target.alreadyConnected === "other_workspace") {
    return "targetConnectedElsewhere"
  }
  return "targetUnavailable"
}

type Props = {
  searchParams: Promise<{
    connect_error?: string
    error?: string
    /** The attempt of a standing link this return is for. */
    link?: string
  }>
}

/**
 * Where the provider sends the browser back. The httpOnly cookie set when the
 * person started the link authorizes this page; the session id alone does not.
 */
export default async function ConnectLinkContinuePage(props: Props) {
  const {
    connect_error: connectError,
    error,
    link: returnedLinkId,
  } = await props.searchParams
  const t = await getTranslations("connectLinkPage")
  const bundleT = await getTranslations("connectLinkBundlePage")
  const cookie = await readConnectLinkCookie()
  if (!cookie) {
    return (
      <ConnectLinkShell
        description={t("invalidDescription")}
        title={t("invalidTitle")}
      />
    )
  }

  const bundle = await resolveBundleContinue({ cookie, returnedLinkId })
  if (bundle.kind === "unavailable") {
    const copy = terminalCopy(t, bundle.reason)
    return (
      <ConnectLinkShell description={copy.description} title={copy.title} />
    )
  }
  if (bundle.kind === "addressGone") {
    return (
      <ConnectLinkShell
        description={bundleT("errorUnavailable")}
        title={bundleT("startAgainTitle")}
      />
    )
  }
  if (bundle.kind === "connected" && bundle.linkPath) {
    redirect(bundle.linkPath)
  }
  if (bundle.kind === "startAgain" || bundle.kind === "providerUnavailable") {
    return (
      <ConnectLinkShell
        description={bundleT(
          bundle.kind === "providerUnavailable"
            ? "errorProviderUnavailable"
            : "startAgainDescription",
        )}
        title={bundleT("startAgainTitle")}
      >
        {bundle.linkPath ? (
          <StartAgainLink
            href={bundle.linkPath}
            label={bundleT("startAgainButton")}
          />
        ) : null}
      </ConnectLinkShell>
    )
  }
  // Only the attempt-failed screens can offer "Start again"; the rest move on by themselves.
  const startAgainPath =
    bundle.kind === "inProgress" || bundle.kind === "attemptFailed"
      ? bundle.linkPath
      : null
  const failedScreen = (
    <ConnectLinkShell
      description={t(
        connectError === "scope_missing"
          ? "scopeMissingDescription"
          : "failedDescription",
      )}
      title={t(
        connectError === "scope_missing" ? "scopeMissingTitle" : "failedTitle",
      )}
    >
      {error ? (
        <p className="mt-3 text-destructive text-sm" role="alert">
          {t(selectErrorKey(error))}
        </p>
      ) : null}
      {startAgainPath ? (
        <StartAgainLink
          href={startAgainPath}
          label={bundleT("startAgainButton")}
        />
      ) : null}
    </ConnectLinkShell>
  )
  // A failed attempt of a standing link was ended when it failed: its own state is gone, the URL says why.
  if (bundle.kind === "attemptFailed") {
    return failedScreen
  }

  const state = await resolveConnectLinkStateForBrowser(cookie)
  switch (state.kind) {
    case "selecting": {
      const provider = providerLabel(state.link.provider)
      const selectableTargets = state.targets.filter(
        (target) => target.selectable,
      )
      const onlyTarget = selectableTargets[0]
      // A standing link's picker names its attempt, so a stale one cannot connect into a newer attempt.
      const pickerLinkId = state.link.bundleId ? state.link.id : undefined
      // One account to connect and no failed attempt to show: connect it
      // straight away. After an error the person retries by hand, so a
      // failing account is never re-submitted in a loop.
      if (selectableTargets.length === 1 && onlyTarget && !error) {
        return (
          <ConnectLinkShell
            description={t("autoConnectDescription")}
            title={t("processingTitle")}
          >
            <div className="mt-6">
              <AutoSubmitTargetForm
                action={selectConnectLinkTargetAction}
                label={onlyTarget.name}
                linkId={pickerLinkId}
                targetId={onlyTarget.id}
              />
            </div>
          </ConnectLinkShell>
        )
      }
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
          {selectableTargets.length === 0 ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {t("noSelectableTarget")}
            </p>
          ) : null}
          {selectableTargets.length === 0 && startAgainPath ? (
            <StartAgainLink
              href={startAgainPath}
              label={bundleT("startAgainButton")}
            />
          ) : null}
          <ul className="mt-6 space-y-2">
            {state.targets.map((target) => (
              <li key={target.id}>
                {target.selectable ? (
                  <form action={selectConnectLinkTargetAction}>
                    <input name="targetId" type="hidden" value={target.id} />
                    {pickerLinkId ? (
                      <input name="linkId" type="hidden" value={pickerLinkId} />
                    ) : null}
                    <button
                      className="w-full rounded-md border px-4 py-3 text-left font-medium hover:bg-accent"
                      type="submit"
                    >
                      {target.name}
                    </button>
                  </form>
                ) : (
                  <div
                    aria-disabled="true"
                    className="w-full rounded-md border px-4 py-3 text-left opacity-60"
                  >
                    <p className="font-medium">{target.name}</p>
                    <p className="mt-1 text-muted-foreground text-sm">
                      {t(unselectableReasonKey(target))}
                    </p>
                  </div>
                )}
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
    case "failed":
      return failedScreen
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
