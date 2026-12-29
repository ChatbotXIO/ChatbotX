import type { Metadata } from "next"
import { headers } from "next/headers"
import { getTranslations } from "next-intl/server"
import { ConnectLinkBundlePage } from "@/features/connect-links/components/connect-link-bundle-page"
import { ConnectLinkShell } from "@/features/connect-links/components/connect-link-shell"
import { isBundleToken } from "@/features/connect-links/lib/bundle-token"
import { providerLabel } from "@/features/connect-links/lib/provider-label"
import { resolveConnectLinkState } from "@/features/connect-links/lib/resolve-link-state"
import { terminalCopy } from "@/features/connect-links/lib/terminal-copy"
import { checkApiRateLimit } from "@/lib/rate-limit/api-rate-limit"
import { getGuestClientIp } from "@/lib/rate-limit/guest-rate-limit"
import { startConnectLinkAction } from "../actions"

const LANDING_LIMIT = 60

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
}

type Props = {
  params: Promise<{ token: string }>
  searchParams: Promise<{ error?: string }>
}

/**
 * Passive landing page for both kinds of link, told apart by the token's
 * prefix: a one-off link (`cbx_cl_`) shows one Continue button, a standing link
 * (`cbx_clb_`) one card per channel. Rendering never starts a session, so link
 * previews (chat unfurlers, scanners) leave the link untouched. Only a POSTed
 * form does.
 */
export default async function ConnectLinkLandingPage(props: Props) {
  const { token } = await props.params
  const { error } = await props.searchParams
  const t = await getTranslations("connectLinkPage")

  const { limited } = await checkApiRateLimit({
    scope: "connect-link-landing-rate-limit",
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

  if (isBundleToken(token)) {
    return <ConnectLinkBundlePage error={error} token={token} />
  }

  const state = await resolveConnectLinkState(token)
  if (
    state.kind === "ready" ||
    state.kind === "processing" ||
    state.kind === "failed"
  ) {
    const provider = providerLabel(state.link.provider)
    return (
      <ConnectLinkShell
        description={
          state.kind === "ready"
            ? t("landingDescription", {
                provider,
                workspace: state.workspaceName,
              })
            : t("resumeDescription", { provider })
        }
        title={t("landingTitle", { provider })}
      >
        {error ? (
          <p className="mt-3 text-destructive text-sm" role="alert">
            {t(
              error === "rateLimited"
                ? "rateLimitedDescription"
                : "startFailed",
            )}
          </p>
        ) : null}
        <form action={startConnectLinkAction} className="mt-6">
          <input name="token" type="hidden" value={token} />
          <button
            className="rounded-md bg-primary px-5 py-2.5 font-medium text-primary-foreground"
            type="submit"
          >
            {t("continueButton", { provider })}
          </button>
        </form>
      </ConnectLinkShell>
    )
  }
  const copy = terminalCopy(
    t,
    state.kind === "connected" ||
      state.kind === "revoked" ||
      state.kind === "expired"
      ? state.kind
      : "invalid",
  )
  return <ConnectLinkShell description={copy.description} title={copy.title} />
}
