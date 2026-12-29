"use server"

import {
  isWorkspaceScheduledForDeletion,
  workspaceService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { connectionService, failSession } from "@chatbotx.io/connections"
import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { z } from "zod"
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

const CONTINUE_PATH = "/connect-link/continue"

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
async function isLinkStillUsable(link: {
  workspaceId: string
  issuerUserId: string | null
  issuerTokenId: string | null
}): Promise<boolean> {
  if (!(link.issuerUserId || link.issuerTokenId)) {
    return false
  }
  const workspace = await workspaceService.findById({ id: link.workspaceId })
  if (isWorkspaceScheduledForDeletion(workspace)) {
    return false
  }
  return !(await checkWorkspaceOwnerAccess({ ownerId: workspace.ownerId }))
}

/** Connects the single account the person picked for this link. */
export async function selectConnectLinkTargetAction(formData: FormData) {
  const parsed = targetIdSchema.safeParse(formData.get("targetId"))
  const cookie = await readConnectLinkCookie()
  if (!(parsed.success && cookie)) {
    redirect(CONTINUE_PATH)
  }
  const { limited } = await checkApiRateLimit({
    scope: "connect-link-select-rate-limit",
    key: getGuestClientIp(await headers()),
    limit: SELECT_LIMIT,
  })
  if (limited) {
    redirect(`${CONTINUE_PATH}?error=rateLimited`)
  }
  const state = await resolveConnectLinkStateForBrowser(cookie)
  if (state.kind !== "selecting") {
    redirect(CONTINUE_PATH)
  }
  let linkUsable: boolean
  try {
    linkUsable = await isLinkStillUsable(state.link)
  } catch (err) {
    // A lookup failure is transient: do not fail the session, let the visitor retry.
    logger.error({ err, linkId: state.link.id }, "connect link recheck failed")
    redirect(`${CONTINUE_PATH}?error=unavailable`)
  }
  if (!linkUsable) {
    logger.warn(
      { linkId: state.link.id, workspaceId: state.link.workspaceId },
      "connect link no longer usable at commit; failing its session",
    )
    // Release the session so the link is not left "in progress" for a visitor
    // who can only ever get this same error again.
    await failSession(state.session, "expired")
    redirect(`${CONTINUE_PATH}?error=unavailable`)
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
    redirect(`${CONTINUE_PATH}?error=unavailable`)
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
    redirect(`${CONTINUE_PATH}?error=${failureReason}`)
  }
  redirect(CONTINUE_PATH)
}
