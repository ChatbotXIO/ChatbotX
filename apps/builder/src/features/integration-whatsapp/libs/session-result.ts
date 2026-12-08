import "server-only"

import { connectSessionService } from "@chatbotx.io/business"
import { z } from "zod"
import type { MessageKey } from "@/features/channel-connect/lib/message-key"
import { getCurrentUserId } from "@/lib/auth/utils"
import { logger } from "@/lib/log"
import {
  CREATE_CHANNEL_ERROR_MESSAGE_KEYS,
  isCreateChannelErrorCode,
} from "@/lib/workspace/create-first-workspace"
import type { WhatsappSessionPurpose } from "./session-purposes"

export type WhatsappSessionStatus = "completed" | "failed" | "cancelled"

/** What a return page shows once for a finished WhatsApp connect session. */
export type WhatsappSessionResult<T> = {
  status: WhatsappSessionStatus
  /** The provider result the callback stored, when it has a valid one. */
  result: T | null
  /** The session's return URL, carrying the flow's own parameters. */
  returnUrl: string
  /** Why the flow failed before it reached Meta, when it did. */
  startErrorKey?: MessageKey
  /** The failure's own message, as the old in-page action showed it. */
  errorMessage?: string
}

/** What the callback stores for a completion that threw. */
const failureResultSchema = z.object({ error: z.string() })

/**
 * Loads the result of the `connectSession` a return page was opened with: only
 * for the user who started it, in this workspace and flow. A stored result that
 * does not match `schema`, or a completed session without one, reads as failed.
 * A known `startError` (the start route's `connectError`) reads as failed too.
 */
export async function loadWhatsappSessionResult<T>(input: {
  sessionId: string | null | undefined
  startError?: string | null
  workspaceId: string
  purpose: WhatsappSessionPurpose
  schema: z.ZodType<T>
}): Promise<WhatsappSessionResult<T> | undefined> {
  if (isCreateChannelErrorCode(input.startError)) {
    return {
      status: "failed",
      result: null,
      returnUrl: "",
      startErrorKey: CREATE_CHANNEL_ERROR_MESSAGE_KEYS[input.startError],
    }
  }
  if (!input.sessionId) {
    return
  }
  const actorUserId = await getCurrentUserId()
  if (!actorUserId) {
    return
  }
  const session = await connectSessionService.findRecentResultForActor({
    id: input.sessionId,
    workspaceId: input.workspaceId,
    actorUserId,
    provider: "whatsapp",
    purpose: input.purpose,
  })
  // A session still in progress (a duplicate callback outwaited its owner) has
  // nothing to restore yet; the parameter stays so a reload can show it.
  if (
    !session ||
    session.status === "pending" ||
    session.status === "authorized"
  ) {
    return
  }
  const returnUrl = session.returnUrl ?? ""
  const failure = failureResultSchema.safeParse(session.providerResult)
  if (session.status === "failed" && failure.success) {
    return {
      status: "failed",
      result: null,
      returnUrl,
      errorMessage: failure.data.error,
    }
  }
  const parsed =
    session.providerResult == null
      ? undefined
      : input.schema.safeParse(session.providerResult)
  const result = parsed?.success ? parsed.data : null
  if (
    (parsed && !parsed.success) ||
    (session.status === "completed" && !result)
  ) {
    logger.warn(
      { sessionId: session.id, purpose: input.purpose },
      "Invalid WhatsApp connect session result",
    )
    return { status: "failed", result: null, returnUrl }
  }
  const status: WhatsappSessionStatus =
    session.status === "completed" || session.status === "cancelled"
      ? session.status
      : "failed"
  return { status, result, returnUrl }
}
