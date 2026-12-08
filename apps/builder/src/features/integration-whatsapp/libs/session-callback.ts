import "server-only"

import { setTimeout as sleep } from "node:timers/promises"
import { connectSessionService, workspaceService } from "@chatbotx.io/business"
import type { ConnectSessionModel } from "@chatbotx.io/database/types"
import { connectWhatsappCapi } from "@/features/integration-whatsapp/actions/connect-capi-core"
import { connectWhatsappNumber } from "@/features/integration-whatsapp/actions/connect-number"
import { reconnectWhatsapp } from "@/features/integration-whatsapp/actions/reconnect-core"
import { requireWorkspacePermission } from "@/lib/auth/require-workspace-permission"
import { getCurrentUser } from "@/lib/auth/utils"
import { clientErrorMessage } from "@/lib/client-error-message"
import { logger } from "@/lib/log"
import { resolveRelayTarget } from "@/lib/oauth-referer"
import {
  checkWorkspaceOwnerAccess,
  workspaceAccessDenialException,
} from "@/lib/workspace/authorize-workspace-access"
import { toConnectResultIntent } from "./connect-result-intent"
import {
  isWhatsappSessionPurpose,
  WHATSAPP_SESSION_FLOWS,
  type WhatsappSessionPurpose,
} from "./session-purposes"

/** How long a duplicate callback waits for the request that owns the claim. */
const CLAIM_WAIT_ATTEMPTS = 30
const CLAIM_WAIT_INTERVAL_MS = 1000

type CompletionInput = {
  code: string
  session: ConnectSessionModel & { platformOwnerId: string }
  user: { id: string }
  /** The session's stored return URL, carrying `integrationId` / `connectExisting`. */
  returnUrl: URL
}

type CompletionOutcome = { completed: boolean; providerResult: unknown }

type WhatsappSessionCompletion = (
  input: CompletionInput,
) => Promise<CompletionOutcome>

/** Reconnect and CAPI change an existing number, so they run as its owner workspace. */
async function loadOwnerContext(input: CompletionInput) {
  const integrationId = input.returnUrl.searchParams.get("integrationId")
  if (!integrationId) {
    throw new Error("Missing WhatsApp integration")
  }
  const workspace = await workspaceService.findById({
    id: input.session.workspaceId,
  })
  const denial = await checkWorkspaceOwnerAccess({ ownerId: workspace.ownerId })
  if (denial) {
    throw workspaceAccessDenialException(denial)
  }
  return { integrationId, ctx: { user: input.user, workspace } }
}

const WHATSAPP_SESSION_COMPLETIONS: Record<
  WhatsappSessionPurpose,
  WhatsappSessionCompletion
> = {
  connect: async ({ code, session, user, returnUrl }) => {
    const result = await connectWhatsappNumber({
      userId: user.id,
      platformOwnerId: session.platformOwnerId,
      input: {
        code,
        workspaceId: session.workspaceId,
        connectExisting: returnUrl.searchParams.get("connectExisting") === "1",
        manualConnect: false,
      },
    })
    const { kind } = toConnectResultIntent(result)
    return {
      completed: kind === "connected" || kind === "selection",
      providerResult: result,
    }
  },
  whatsapp_reconnect: async (input) => {
    const { integrationId, ctx } = await loadOwnerContext(input)
    const result = await reconnectWhatsapp({
      code: input.code,
      platformOwnerId: input.session.platformOwnerId,
      integrationWhatsappId: integrationId,
      workspaceId: input.session.workspaceId,
      ctx,
    })
    return { completed: true, providerResult: result }
  },
  capi: async (input) => {
    const { integrationId, ctx } = await loadOwnerContext(input)
    const result = await connectWhatsappCapi({
      code: input.code,
      platformOwnerId: input.session.platformOwnerId,
      integrationId,
      workspaceId: input.session.workspaceId,
      ctx,
    })
    return { completed: true, providerResult: result }
  },
}

/**
 * A duplicate callback (a reload while the code is exchanged) returns once the
 * first one settles. Past the wait the return page restores nothing for the
 * still-authorized session, so a later reload shows the real result.
 */
async function waitForClaimOwner(key: { id: string; workspaceId: string }) {
  for (let attempt = 0; attempt < CLAIM_WAIT_ATTEMPTS; attempt++) {
    const current = await connectSessionService.findByIdForWorkspace(key)
    if (current?.status !== "authorized") {
      return
    }
    await sleep(CLAIM_WAIT_INTERVAL_MS)
  }
}

export async function handleWhatsappSessionCallback(
  url: URL,
  state: string,
): Promise<Response> {
  const [id, nonce] = state.split(".")
  const session = await connectSessionService.findByNonce(nonce)
  if (
    !(
      session &&
      session.id === id &&
      session.provider === "whatsapp" &&
      session.returnUrl &&
      isWhatsappSessionPurpose(session.purpose)
    )
  ) {
    return new Response("Not found", { status: 404 })
  }
  if (session.originHost && url.host !== session.originHost) {
    const target = await resolveRelayTarget(
      url,
      `https://${session.originHost}`,
    )
    return target
      ? Response.redirect(target, 303)
      : new Response("Not found", { status: 404 })
  }
  const { purpose } = session
  const complete = WHATSAPP_SESSION_COMPLETIONS[purpose]
  const key = { id: session.id, workspaceId: session.workspaceId }
  const returnUrl = new URL(session.returnUrl, url.origin)
  const returnToPage = () => {
    const target = new URL(
      WHATSAPP_SESSION_FLOWS[purpose].returnPath(session.workspaceId),
      url.origin,
    )
    for (const name of WHATSAPP_SESSION_FLOWS[purpose].keptParams) {
      const value = returnUrl.searchParams.get(name)
      if (value) {
        target.searchParams.set(name, value)
      }
    }
    target.searchParams.set("connectSession", session.id)
    return Response.redirect(target, 303)
  }
  const user = await getCurrentUser()
  if (!user || user.id !== session.actorUserId) {
    await connectSessionService.fail({
      ...key,
      errorCode: "internal_error",
      statuses: ["pending"],
    })
    return returnToPage()
  }
  try {
    // Only the request that moves `pending` to `authorized` exchanges the
    // single-use code. It is never released: a failed exchange consumes it.
    await connectSessionService.claimCompletion(key)
  } catch (err) {
    logger.warn(
      { err, sessionId: session.id },
      "Failed to claim WhatsApp authorization",
    )
    await waitForClaimOwner(key)
    return returnToPage()
  }
  const error = url.searchParams.get("error")
  if (error === "access_denied") {
    await connectSessionService.cancel(key)
    return returnToPage()
  }
  const code = url.searchParams.get("code")
  if (error || !code) {
    await connectSessionService.fail({
      ...key,
      errorCode: "provider_error",
      statuses: ["authorized"],
    })
    return returnToPage()
  }
  try {
    if (!session.platformOwnerId) {
      throw new Error("Missing WhatsApp session credential owner")
    }
    // The actor may have lost the role the start route required while at Meta.
    await requireWorkspacePermission(session.workspaceId, "superAdmin")
    const outcome = await complete({
      code,
      session: { ...session, platformOwnerId: session.platformOwnerId },
      user,
      returnUrl,
    })
    if (outcome.completed) {
      await connectSessionService.completeAuthorization({
        ...key,
        providerResult: outcome.providerResult,
      })
    } else {
      await connectSessionService.fail({
        ...key,
        errorCode: "provider_error",
        providerResult: outcome.providerResult,
        statuses: ["authorized"],
      })
    }
  } catch (err) {
    logger.error({ err, sessionId: session.id }, "WhatsApp callback failed")
    // The return page shows what the old in-page action showed for this error.
    await connectSessionService.fail({
      ...key,
      errorCode: "internal_error",
      providerResult: { error: clientErrorMessage(err) },
      statuses: ["authorized"],
    })
  }
  return returnToPage()
}
