import {
  type VoiceCallSession,
  voiceCallSessionStore,
} from "@chatbotx.io/redis"
import type { ContextQueue } from "@chatbotx.io/sdk"
import type { VoiceInboundPayload } from "../schema"
import { hasMenu, IDLE_HANGUP_MS, PENDING_HANGUP_MS } from "./call-rules"

/** I/O helpers shared by every voice provider's state machine. */

/** Hands a caller event to the integration worker for this inbox. */
export const enqueueInbound = async (
  queue: ContextQueue,
  inboxId: string,
  name: "incomingMessage" | "voiceCallStarted",
  payload: VoiceInboundPayload,
) =>
  await queue.add(name, {
    type: name,
    data: {
      integrationType: "voice",
      integrationIdentifier: inboxId,
      payload,
    },
  })

/** Whether a Get User Data question is pending; read at most once per `ctx`. */
export const hasPendingChallenge = (
  ctx: {
    loadPendingChallenge: (conversationId: string) => Promise<boolean>
    pendingChallenge?: Promise<boolean>
  },
  session: Pick<VoiceCallSession, "conversationId">,
): Promise<boolean> => {
  const { conversationId } = session
  if (!conversationId) {
    return Promise.resolve(false)
  }
  ctx.pendingChallenge ??= ctx.loadPendingChallenge(conversationId)
  return ctx.pendingChallenge
}

/**
 * Silence with no question pending: whether the call should hang up.
 *
 * A pending quick-reply menu keeps the call listening for
 * {@link PENDING_HANGUP_MS}. The window starts with the listen period this
 * first silence ends (`listenWindowMs` ago), never before the last outgoing
 * message, so the caller is listened to for that long in total. With no menu,
 * the call hangs up once nothing was sent or queued for {@link IDLE_HANGUP_MS}.
 */
export async function silenceShouldHangUp(p: {
  callId: string
  session: Pick<
    VoiceCallSession,
    "digitMap" | "pendingSince" | "lastOutgoingAt" | "startedAt" | "queue"
  >
  now: number
  listenWindowMs: number
}): Promise<boolean> {
  const { callId, session, now } = p
  if (hasMenu(session)) {
    let since = session.pendingSince
    if (since === null || since < session.lastOutgoingAt) {
      since = Math.max(session.lastOutgoingAt, now - p.listenWindowMs)
      await voiceCallSessionStore.setPending(callId, since)
    }
    return now - since >= PENDING_HANGUP_MS
  }
  if (session.pendingSince !== null) {
    await voiceCallSessionStore.setPending(callId, null)
  }
  const lastActivity = Math.max(session.lastOutgoingAt, session.startedAt)
  return session.queue.length === 0 && now - lastActivity >= IDLE_HANGUP_MS
}
