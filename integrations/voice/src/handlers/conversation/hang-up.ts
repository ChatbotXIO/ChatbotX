import { type VoiceQueueItem, voiceCallSessionStore } from "@chatbotx.io/redis"
import type { Context, ConversationHandlers } from "@chatbotx.io/sdk"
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

type EndItem = Extract<VoiceQueueItem, { kind: "hangup" }>

/**
 * Ends the contact's live call (a hang up, or a transfer when `item` has a
 * `transferTo`) after everything queued before it has been spoken: queued
 * behind playback, or done now when the call is idle. No live call →
 * nothing to do.
 */
async function endLiveCall(
  ctx: Context<VoiceAuthValue>,
  contactSourceId: string,
  item: EndItem,
): Promise<void> {
  const inboxId = getVoiceInboxId(ctx)
  const callId = await voiceCallSessionStore.findActiveCallId(
    inboxId,
    contactSourceId,
  )
  if (!callId) {
    return
  }
  if (voiceProviderFromAuth(ctx.auth) === "audiocodes") {
    const playbackId = createId()
    const result = await voiceCallSessionStore.deliverItem(
      callId,
      item,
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
  const result = await voiceCallSessionStore.deliverItem(callId, item, null)
  if (result.outcome !== "play") {
    return
  }
  // Text still held for a question that never came is spoken before the
  // hang up or transfer, not dropped.
  const text = result.played
    .flatMap((played) => (played.kind === "say" ? [played.text] : []))
    .join(" ")
  await updateLiveCall(
    creds,
    callId,
    hangupTwiml({
      ...(text ? { text } : {}),
      transferTo: item.transferTo,
    }),
  )
}

export const hangUpCall: NonNullable<
  ConversationHandlers<VoiceAuthValue>["hangUpCall"]
> = async ({ ctx, data }) => {
  await endLiveCall(ctx, data.contact.sourceId, { kind: "hangup" })
}

/** Transfers the contact's live call to `phoneNumber` (E.164). */
export const transferCall: NonNullable<
  ConversationHandlers<VoiceAuthValue>["transferCall"]
> = async ({ ctx, data }) => {
  await endLiveCall(ctx, data.contact.sourceId, {
    kind: "hangup",
    transferTo: data.phoneNumber,
  })
}
