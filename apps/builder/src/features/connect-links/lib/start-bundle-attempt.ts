import "server-only"
import { deriveConnectLinkStatus } from "@chatbotx.io/business/connect-link"
import { connectLinkBundleService } from "@chatbotx.io/business/connect-link-bundle"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { IntegrationType } from "@chatbotx.io/database/partials"
import { logger } from "@/lib/log"
import { resolveConnectableLinkProviders } from "./connectable-link-providers"
import {
  type StartedConnectLinkSession,
  startSessionForLink,
} from "./start-link-session"

/** Why a Connect click did not lead to the provider, as the hosted page words it. */
export type BundleStartFailure =
  | "busy"
  | "providerUnavailable"
  | "startAgain"
  | "unavailable"
  | "startFailed"

export type BundleStartResult =
  | ({ kind: "started" } & StartedConnectLinkSession)
  | { kind: "failed"; reason: BundleStartFailure }

const FAILURE_BY_ERROR_CODE: Record<string, BundleStartFailure> = {
  connectLinkBundleBusy: "busy",
  connectLinkBundleProviderUnavailable: "providerUnavailable",
  connectLinkUnavailable: "unavailable",
}

const failureOf = (err: unknown): BundleStartFailure => {
  if (err instanceof ChatbotXException) {
    logger.warn({ err }, "connect link bundle attempt could not be started")
    return FAILURE_BY_ERROR_CODE[err.code] ?? "startFailed"
  }
  logger.error({ err }, "connect link bundle attempt could not be started")
  return "startFailed"
}

const failed = (reason: BundleStartFailure): BundleStartResult => ({
  kind: "failed",
  reason,
})

/**
 * A Connect click on a standing link's card: mints one single-use attempt for
 * the channel and starts its OAuth session through the same code as a one-off
 * link. `attemptToken` makes a double click return the one attempt. Only the
 * request that created an attempt may release it when the session cannot be
 * started (it alone holds the attempt's token). Whatever fails, the visitor
 * gets a retry screen, never a stack trace.
 */
export const startBundleAttempt = async (input: {
  token: string
  provider: IntegrationType
  attemptToken: string
  browserCookie: string | undefined
}): Promise<BundleStartResult> => {
  try {
    return await startAttempt(input)
  } catch (err) {
    return failed(failureOf(err))
  }
}

const startAttempt = async (input: {
  token: string
  provider: IntegrationType
  attemptToken: string
  browserCookie: string | undefined
}): Promise<BundleStartResult> => {
  const view = await connectLinkBundleService.findByToken(input.token)
  if (view?.status !== "active") {
    return failed("unavailable")
  }
  const connectable = await resolveConnectableLinkProviders(
    view.bundle.workspaceId,
  )
  if (
    !(
      view.bundle.providers.includes(input.provider) &&
      connectable.includes(input.provider)
    )
  ) {
    return failed("providerUnavailable")
  }

  const attempt = await connectLinkBundleService.createAttempt({
    token: input.token,
    provider: input.provider,
    attemptToken: input.attemptToken,
  })

  const linkStatus = deriveConnectLinkStatus(attempt.link)
  if (linkStatus !== "pending" && linkStatus !== "in_progress") {
    // A replay of an attempt that was revoked, expired or already connected.
    return failed("startAgain")
  }
  try {
    return {
      kind: "started",
      ...(await startSessionForLink(attempt.link, input.browserCookie)),
    }
  } catch (err) {
    const original = failureOf(err)
    // Cleanup first and on its own: a failed diagnosis must not leave the attempt behind.
    const heldByAnotherRequest =
      attempt.kind === "created" &&
      (await releaseCreatedAttempt(attempt.link, attempt.token))
    const reason = await explainFailure(original, input)
    // A duplicate submit's other request owns this attempt, and a replay another
    // browser is already mid-way through cannot be adopted: nothing is wrong with the link.
    return failed(
      (attempt.kind === "replayed" || heldByAnotherRequest) &&
        reason === "unavailable"
        ? "startAgain"
        : reason,
    )
  }
}

/**
 * The session start reports a revoked attempt as plain "unavailable". If that is
 * because the channel was unticked between the click and the bind, say so.
 */
const explainFailure = async (
  reason: BundleStartFailure,
  input: { token: string; provider: IntegrationType },
): Promise<BundleStartFailure> => {
  if (reason !== "unavailable") {
    return reason
  }
  try {
    const view = await connectLinkBundleService.findByToken(input.token)
    return view?.status === "active" &&
      !view.bundle.providers.includes(input.provider)
      ? "providerUnavailable"
      : reason
  } catch (err) {
    // A diagnosis is a nicety: it never replaces the failure being explained.
    logger.warn({ err }, "connect link bundle failure could not be explained")
    return reason
  }
}

const releaseCreatedAttempt = async (
  link: { id: string; workspaceId: string },
  childToken: string,
): Promise<boolean> => {
  try {
    return await connectLinkBundleService.releaseAttempt({
      linkId: link.id,
      workspaceId: link.workspaceId,
      childToken,
    })
  } catch (err) {
    // The attempt then expires on its own (one hour); the visitor still gets the original error.
    logger.error(
      { err, linkId: link.id },
      "connect link attempt release failed",
    )
    return false
  }
}
