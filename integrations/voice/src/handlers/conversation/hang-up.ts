import { voiceCallSessionStore } from "@chatbotx.io/redis"
import type { ConversationHandlers } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { pushPlayed } from "../../audiocodes/push"
import {
  getVoiceInboxId,
  twilioCredsFromAuth,
  voiceProviderFromAuth,
} from "../../lib/context"
import type { VoiceAuthValue } from "../../schema"
import { hangupTwiml } from "../../twilio/twiml"
import { updateLiveCall } from "../message/deliver"

/**
 * Ends the contact's live call after everything queued before it has been
 * spoken: queued behind playback, or hung up now when the call is idle. No
 * live call → nothing to do.
 */
export const hangUpCall: NonNullable<
  ConversationHandlers<VoiceAuthValue>["hangUpCall"]
> = async ({ ctx, data }) => {
  const inboxId = getVoiceInboxId(ctx)
  const callId = await voiceCallSessionStore.findActiveCallId(
    inboxId,
    data.contact.sourceId,
  )
  if (!callId) {
    return
  }
  if (voiceProviderFromAuth(ctx.auth) === "audiocodes") {
    const playbackId = createId()
    const result = await voiceCallSessionStore.deliverItem(
      callId,
      { kind: "hangup" },
      null,
      Date.now(),
      { playbackId },
    )
    if (result.outcome === "play") {
      await pushPlayed(callId, result.played, playbackId)
    }
    return
  }
  // Resolved first so a config error never leaves the session "playing".
  const creds = await twilioCredsFromAuth(ctx.auth)
  const result = await voiceCallSessionStore.deliverItem(
    callId,
    { kind: "hangup" },
    null,
  )
  if (result.outcome !== "play") {
    return
  }
  // Text still held for a question that never came is spoken before the
  // hang up, not dropped.
  const text = result.played
    .flatMap((item) => (item.kind === "say" ? [item.text] : []))
    .join(" ")
  await updateLiveCall(creds, callId, hangupTwiml(text ? { text } : undefined))
}
