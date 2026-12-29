import { getTranslations } from "next-intl/server"
import { resolveBundlePage } from "../lib/resolve-bundle-page"
import type { BundleStartFailure } from "../lib/start-bundle-attempt"
import { type TerminalKind, terminalCopy } from "../lib/terminal-copy"
import { ConnectLinkBundleCard } from "./connect-link-bundle-card"
import { ConnectLinkOpenedBeacon } from "./connect-link-opened-beacon"
import { ConnectLinkShell } from "./connect-link-shell"

const TERMINAL_KIND = {
  invalid: "invalid",
  turnedOff: "revoked",
  expired: "expired",
} as const satisfies Record<string, TerminalKind>

/** Why the last Connect click did not reach the provider. */
const ERROR_KEYS = {
  busy: "errorBusy",
  rateLimited: "errorRateLimited",
  providerUnavailable: "errorProviderUnavailable",
  startAgain: "errorStartAgain",
  unavailable: "errorUnavailable",
  startFailed: "errorStartFailed",
} as const satisfies Record<BundleStartFailure | "rateLimited", string>

/** `?error=` is visitor input: only own keys count (`constructor` is not a reason). */
const errorKeyOf = (error: string | undefined) =>
  error !== undefined && Object.hasOwn(ERROR_KEYS, error)
    ? ERROR_KEYS[error as keyof typeof ERROR_KEYS]
    : undefined

/**
 * The hosted page of a standing link: one card per channel the link offers and
 * can connect now. Rendering never starts anything; only a card's own form does.
 */
export async function ConnectLinkBundlePage({
  token,
  error,
}: {
  token: string
  error: string | undefined
}) {
  const [t, legacyT, state] = await Promise.all([
    getTranslations("connectLinkBundlePage"),
    getTranslations("connectLinkPage"),
    resolveBundlePage(token),
  ])
  if (state.kind !== "active") {
    const copy = terminalCopy(legacyT, TERMINAL_KIND[state.kind])
    return (
      <ConnectLinkShell description={copy.description} title={copy.title} />
    )
  }
  if (state.cards.length === 0) {
    return (
      <ConnectLinkShell
        description={t("nothingToConnectDescription")}
        title={t("nothingToConnectTitle")}
      >
        <ConnectLinkOpenedBeacon token={token} />
      </ConnectLinkShell>
    )
  }
  const errorKey = errorKeyOf(error)
  return (
    <ConnectLinkShell
      description={t("description", { workspace: state.workspaceName })}
      title={t("title")}
      width="wide"
    >
      <ConnectLinkOpenedBeacon token={token} />
      {errorKey ? (
        <p
          className="mt-4 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-destructive text-sm"
          role="alert"
        >
          {t(errorKey)}
        </p>
      ) : null}
      <ul className="mt-6 space-y-3">
        {state.cards.map((card) => (
          <ConnectLinkBundleCard
            accounts={card.accounts}
            attemptToken={crypto.randomUUID()}
            channel={card.channel}
            hiddenAccountCount={card.hiddenAccountCount}
            key={card.provider}
            provider={card.provider}
            token={token}
          />
        ))}
      </ul>
    </ConnectLinkShell>
  )
}
