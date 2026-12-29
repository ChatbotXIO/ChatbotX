"use server"

import {
  isWorkspaceScheduledForDeletion,
  workspaceService,
} from "@chatbotx.io/business"
import { connectLinkService } from "@chatbotx.io/business/connect-link"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { connectionService, failSession } from "@chatbotx.io/connections"
import type { ConnectLinkModel } from "@chatbotx.io/database/types"
import { isBigintId } from "@chatbotx.io/utils/bigint-id"
import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { z } from "zod"
import {
  connectLinkContinuePath,
  continueReturnPath,
} from "@/features/connect-links/lib/continue-path"
import {
  readConnectLinkCookie,
  setConnectLinkCookie,
} from "@/features/connect-links/lib/link-cookie"
import { resolveConnectLinkStateForBrowser } from "@/features/connect-links/lib/resolve-link-state"
import { startConnectLinkSession } from "@/features/connect-links/lib/start-link-session"
import { setConnectSessionBindingCookie } from "@/lib/connect-session-browser-binding"
import { logger } from "@/lib/log"
import { checkApiRateLimit } from "@/lib/rate-limit/api-rate-limit"
import { getGuestClientIp } from "@/lib/rate-limit/guest-rate-limit"
import { checkWorkspaceOwnerAccess } from "@/lib/workspace/authorize-workspace-access"

const LINK_TOKEN_PATTERN = /^cbx_cl_[A-Za-z0-9_-]{43}$/
const START_LIMIT = 20
const SELECT_LIMIT = 20
// 32 random bytes, base64url: anything else is never a real link.
const tokenSchema = z.string().regex(LINK_TOKEN_PATTERN)
const targetIdSchema = z.string().min(1).max(500)
// The attempt a standing link's picker was rendered for; a one-off link's picker has none.
const linkIdSchema = z.string().refine(isBigintId)

type ConnectFailureReason =
  | "limitReached"
  | "duplicated"
  | "unavailable"
  | "providerRejected"
  | "internal"

const connectFailureReason = (
  outcomes: { status: string; reason?: string }[],
): ConnectFailureReason | undefined => {
  const first = outcomes[0]
  // Another request is already connecting this target: not a failure, and the
  // in-flight attempt must not be failed from under it.
  if (first?.reason === "inProgress") {
    return
  }
  if (first?.status === "limitReached") {
    return "limitReached"
  }
  if (first?.status === "duplicated") {
    return "duplicated"
  }
  if (first?.reason === "providerRejected") {
    return "providerRejected"
  }
  if (first?.reason === "internalError") {
    return "internal"
  }
  return "unavailable"
}

/** Starts the authorization. A failure goes back to the landing page, never a stack trace. */
export async function startConnectLinkAction(formData: FormData) {
  const parsed = tokenSchema.safeParse(formData.get("token"))
  if (!parsed.success) {
    redirect("/connect-link/unknown")
  }
  const token = parsed.data
  const { limited } = await checkApiRateLimit({
    scope: "connect-link-start-rate-limit",
    key: getGuestClientIp(await headers()),
    limit: START_LIMIT,
  })
  if (limited) {
    redirect(`/connect-link/${encodeURIComponent(token)}?error=rateLimited`)
  }

  let target: string
  try {
    const started = await startConnectLinkSession(
      token,
      await readConnectLinkCookie(),
    )
    target = started.redirectTo
    if (started.cookie) {
      await setConnectLinkCookie(started.cookie)
    }
    if (started.browserBinding) {
      await setConnectSessionBindingCookie(
        started.browserBinding.session,
        started.browserBinding.secret,
      )
    }
  } catch (err) {
    if (err instanceof ChatbotXException) {
      logger.warn({ err }, "connect link could not be started")
    } else {
      logger.error({ err }, "connect link could not be started")
    }
    redirect(`/connect-link/${encodeURIComponent(token)}?error=unavailable`)
  }
  redirect(target)
}

/**
 * A link may outlive its issuer or the workspace's standing: recheck at
 * commit, not only at start.
 */
async function isLinkStillUsable(link: ConnectLinkModel): Promise<boolean> {
  const workspace = await workspaceService.findById({ id: link.workspaceId })
  if (isWorkspaceScheduledForDeletion(workspace)) {
    return false
  }
  // The one issuer rule (`lockLiveIssuer`): every issuer still stands and a
  // person is still an admin. The commit repeats it inside its transaction.
  if (!(await connectLinkService.isIssuerLive(link))) {
    return false
  }
  return !(await checkWorkspaceOwnerAccess({ ownerId: workspace.ownerId }))
}

/** Connects the single account the person picked for this link. */
export async function selectConnectLinkTargetAction(formData: FormData) {
  const parsed = targetIdSchema.safeParse(formData.get("targetId"))
  const submittedLink = formData.get("linkId")
  const parsedLinkId = linkIdSchema.safeParse(submittedLink)
  // The attempt this form was rendered for, echoed on every early redirect so
  // the continue page can tell this tab's attempt from the cookie's.
  const formLinkId = parsedLinkId.success ? parsedLinkId.data : undefined
  const cookie = await readConnectLinkCookie()
  if (!(parsed.success && cookie)) {
    redirect(continueReturnPath(formLinkId))
  }
  const { limited } = await checkApiRateLimit({
    scope: "connect-link-select-rate-limit",
    key: getGuestClientIp(await headers()),
    limit: SELECT_LIMIT,
  })
  if (limited) {
    redirect(continueReturnPath(formLinkId, "rateLimited"))
  }
  const state = await resolveConnectLinkStateForBrowser(cookie)
  if (state.kind !== "selecting") {
    redirect(continueReturnPath(formLinkId))
  }
  // The cookie may now belong to another attempt (another tab started one):
  // a picker rendered for an older attempt must never connect into this one.
  // A one-off link's picker carries no id and is accepted as before.
  const submittedOther = submittedLink !== null && formLinkId !== state.link.id
  if (submittedOther || (submittedLink === null && state.link.bundleId)) {
    redirect(continueReturnPath(formLinkId ?? state.link.id))
  }
  let linkUsable: boolean
  try {
    linkUsable = await isLinkStillUsable(state.link)
  } catch (err) {
    // A lookup failure is transient: do not fail the session, let the visitor retry.
    logger.error({ err, linkId: state.link.id }, "connect link recheck failed")
    redirect(connectLinkContinuePath(state.link, "unavailable"))
  }
  if (!linkUsable) {
    logger.warn(
      { linkId: state.link.id, workspaceId: state.link.workspaceId },
      "connect link no longer usable at commit; failing its session",
    )
    // Release the session so the link is not left "in progress" for a visitor
    // who can only ever get this same error again.
    await failSession(state.session, "expired")
    redirect(connectLinkContinuePath(state.link, "unavailable"))
  }
  let failureReason: ConnectFailureReason | undefined
  try {
    const result = await connectionService.connectTargets({
      sessionId: state.session.id,
      workspaceId: state.link.workspaceId,
      targetIds: [parsed.data],
      actorUserId: state.link.issuerUserId,
    })
    if (
      !result.outcomes.some((outcome) => outcome.status === "connected") &&
      result.outcomes.length > 0
    ) {
      failureReason = connectFailureReason(result.outcomes)
    }
  } catch (err) {
    if (err instanceof ChatbotXException) {
      logger.warn({ err, linkId: state.link.id }, "connect link target failed")
    } else {
      logger.error({ err, linkId: state.link.id }, "connect link target failed")
    }
    redirect(connectLinkContinuePath(state.link, "unavailable"))
  }
  if (failureReason) {
    // Terminal reasons release the link so the visitor is not stuck on a
    // picker that can never succeed.
    if (failureReason === "unavailable" || failureReason === "limitReached") {
      await failSession(
        state.session,
        failureReason === "limitReached" ? "quota_exceeded" : "expired",
      )
    }
    redirect(connectLinkContinuePath(state.link, failureReason))
  }
  redirect(connectLinkContinuePath(state.link))
}
