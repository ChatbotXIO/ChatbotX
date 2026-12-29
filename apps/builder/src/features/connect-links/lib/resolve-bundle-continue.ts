import "server-only"
import {
  connectLinkService,
  deriveConnectLinkStatus,
} from "@chatbotx.io/business/connect-link"
import { connectLinkBundleService } from "@chatbotx.io/business/connect-link-bundle"
import { bundlePagePath } from "./bundle-token"
import type { TerminalKind } from "./terminal-copy"

/**
 * How the continue page treats the browser coming back from a provider for an
 * attempt of a standing link:
 * - `legacy`: not such an attempt, render the one-off link flow;
 * - `unavailable`: the standing link itself was turned off or has expired;
 * - `addressGone`: the cookie matches no attempt (the link got a new address, or
 *   its issuer was deleted): nothing to derive an address from;
 * - `connected`: the account is saved, go back to the link's page;
 * - `startAgain`: this tab is stale or the attempt expired;
 * - `attemptFailed`: the attempt ended in a failure or a refusal (a failed
 *   attempt of a standing link is ended, so its cap slot is freed); the page
 *   says why from the URL and offers "Start again";
 * - `providerUnavailable`: the attempt was cancelled because its channel was
 *   unticked from the link;
 * - `inProgress`: render the attempt's own state, offering "Start again".
 * `linkPath` is the standing link's page, only when the link is still active.
 */
export type BundleContinue =
  | { kind: "legacy" }
  | {
      kind: "unavailable"
      reason: Extract<TerminalKind, "revoked" | "expired">
    }
  | { kind: "addressGone" }
  | { kind: "connected"; linkPath: string | null }
  | { kind: "startAgain"; linkPath: string | null }
  | { kind: "attemptFailed"; linkPath: string | null }
  | { kind: "providerUnavailable"; linkPath: string | null }
  | { kind: "inProgress"; linkPath: string | null }

/**
 * `cookie` proves which attempt this browser started; `returnedLinkId` is the
 * attempt the provider sent it back for. They differ when a newer attempt was
 * started in another tab: the older tab is stale. The standing link's address
 * is only ever derived from the cookie's own attempt, never from an id in the
 * URL, and a stale tab gets it only when both attempts belong to the same link
 * (a browser holding two links in two tabs is not sent to the other one).
 */
export const resolveBundleContinue = async (input: {
  cookie: string | undefined
  returnedLinkId: string | undefined
}): Promise<BundleContinue> => {
  if (!input.returnedLinkId) {
    return { kind: "legacy" }
  }
  // One read: the cookie that is checked is the cookie the address is released for.
  const attempt = await connectLinkBundleService.findAttemptByBrowserCookie(
    input.cookie,
  )
  if (!attempt) {
    const legacy = await connectLinkService.findByBrowserCookie(input.cookie)
    // Neither a one-off link's cookie: a "New link" cancelled the attempt and cleared its cookie (or it is too old); the new address is not for this browser.
    return legacy && !legacy.bundleId
      ? { kind: "legacy" }
      : { kind: "addressGone" }
  }
  const { child, bundle } = attempt
  if (attempt.status === "turned_off") {
    return { kind: "unavailable", reason: "revoked" }
  }
  if (attempt.status === "expired") {
    return { kind: "unavailable", reason: "expired" }
  }
  const linkPath = attempt.linkToken ? bundlePagePath(attempt.linkToken) : null
  if (child.id !== input.returnedLinkId) {
    const sameLink = await connectLinkBundleService.isAttemptOfBundle({
      linkId: input.returnedLinkId,
      bundleId: bundle.id,
    })
    return { kind: "startAgain", linkPath: sameLink ? linkPath : null }
  }
  const status = deriveConnectLinkStatus(child)
  if (status === "connected") {
    return { kind: "connected", linkPath }
  }
  if (status === "revoked") {
    return {
      kind: bundle.providers.includes(child.provider)
        ? "attemptFailed"
        : "providerUnavailable",
      linkPath,
    }
  }
  if (status === "expired") {
    return { kind: "startAgain", linkPath }
  }
  return { kind: "inProgress", linkPath }
}
