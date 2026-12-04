import {
  type ButtonStepProps,
  encodeButtonPayload,
  extractMetadata,
  type MetadataPayload,
  stepTypes,
} from "@chatbotx.io/flow-config"
import {
  AUDIOCODES_COLLECT_SESSION_PARAMS,
  audiocodesConfig,
  VOICE_HOLD_CAP_MS,
  type VoiceQueueItem,
  voiceAudioCodesLink,
  voiceCallSessionStore,
} from "@chatbotx.io/redis"
import {
  ChannelError,
  ChannelErrorCategory,
  type Context,
  getCanonicalReplyPayload,
  type MessageButtonTemplate,
  type MessageHandlers,
  type OutgoingContact,
  type OutgoingSendResult,
  VoiceCallEndedError,
} from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { pushPlayed } from "../../audiocodes/push"
import {
  getVoiceInboxId,
  twilioCredsFromAuth,
  voiceProviderFromAuth,
} from "../../lib/context"
import { logger } from "../../lib/logger"
import type { VoiceAuthValue } from "../../schema"
import {
  TwilioApiError,
  TwilioAuthError,
  type TwilioCreds,
  updateTwilioCall,
} from "../../twilio/api"
import { speakModeFor, speakTwiml, splitSpeech } from "../../twilio/twiml"
import { voiceTwilioUrl, voiceWebhookBaseUrl } from "../../twilio/urls"

/** Twilio caps the `Twiml` parameter of a live-call update at 4000 characters. */
const TWILIO_UPDATE_TWIML_MAX_CHARS = 4000

/** A caller presses 1..9; quick replies past the ninth are not reachable. */
const MAX_DIGIT_CHOICES = 9

const buttonPostback = (b: MessageButtonTemplate): string | null => {
  try {
    const p = getCanonicalReplyPayload(b)
    return p ? p : null
  } catch {
    return null
  }
}

/** Digit N selects the N-th quick reply; buttons without a postback are skipped. */
export function buildDigitMap(
  quickReplies: MessageButtonTemplate[] | undefined,
): Record<string, string> {
  const digitMap: Record<string, string> = {}
  for (const [i, qr] of (quickReplies ?? [])
    .slice(0, MAX_DIGIT_CHOICES)
    .entries()) {
    const postback =
      "postback" in qr && typeof qr.postback === "string"
        ? buttonPostback(qr)
        : null
    if (postback) {
      digitMap[String(i + 1)] = postback
    }
  }
  return digitMap
}

/** Maps Twilio failures other than "call ended" onto the shared channel error. */
const toChannelError = (err: unknown): unknown => {
  if (err instanceof TwilioAuthError) {
    return new ChannelError(err.message, ChannelErrorCategory.AUTH_FAILED, {
      code: 401,
      httpStatusCode: 401,
    })
  }
  if (err instanceof TwilioApiError) {
    let category: ChannelErrorCategory = ChannelErrorCategory.UNKNOWN
    if (err.status === 429) {
      category = ChannelErrorCategory.RATE_LIMITED
    } else if (err.status >= 500) {
      category = ChannelErrorCategory.NETWORK_ERROR
    }
    return new ChannelError(err.message, category, {
      code: err.code ?? err.status,
      httpStatusCode: err.status,
    })
  }
  return err
}

/** Sends a call update; a call Twilio reports as ended clears the session. */
export async function updateLiveCall(
  creds: TwilioCreds,
  callId: string,
  twiml: string,
): Promise<"ok" | "callEnded"> {
  let result: "ok" | "callEnded"
  try {
    result = await updateTwilioCall(creds, callId, { twiml })
  } catch (err) {
    throw toChannelError(err)
  }
  if (result === "callEnded") {
    await voiceCallSessionStore.end(callId)
  }
  return result
}

type SpeakUrls = { gatherUrl: string; nextUrl: string }

type SayItem = Extract<VoiceQueueItem, { kind: "say" }>

const isSay = (item: VoiceQueueItem): item is SayItem => item.kind === "say"

/**
 * Puts a batch the store says to play now on the line, in one call update:
 * held pre-question text and the item that released it. The mode follows
 * the batch's last item, so instruction + question is one answer-mode
 * Gather. What does not fit Twilio's 4000-character cap goes back to the
 * front of the queue (`/next` speaks it; the last part keeps its mode).
 */
async function playOnLine(
  creds: TwilioCreds,
  callId: string,
  items: SayItem[],
  urls: SpeakUrls,
): Promise<"ok" | "callEnded"> {
  const twimlFor = (batch: SayItem[]) =>
    speakTwiml({
      texts: batch.map((item) => item.text),
      ...urls,
      mode: speakModeFor(batch.at(-1) ?? {}),
    })
  let count = items.length
  while (
    count > 1 &&
    twimlFor(items.slice(0, count)).length > TWILIO_UPDATE_TWIML_MAX_CHARS
  ) {
    count -= 1
  }
  // The store only answers "play" when the call was idle, i.e. listening:
  // this update interrupts that listen (spurious-recognition window).
  // Independent fields, each written atomically: no ordering between them.
  await Promise.all([
    voiceCallSessionStore.requeueFront(callId, items.slice(count)),
    voiceCallSessionStore.markInterrupted(callId, Date.now()),
  ])
  return await updateLiveCall(creds, callId, twimlFor(items.slice(0, count)))
}

/**
 * The hold cap passed: pre-question text whose question did not follow is
 * spoken on its own (pending mode). Runs detached from the send so the chat
 * job, which the flow runner waits for before it runs the question step, is
 * never delayed. Safe to lose (a worker restart): held text is also released
 * by the next delivery, `/next` once the cap passed, `/silence` and a hang
 * up; `flushHeld` takes it atomically, so it is never spoken twice.
 */
function scheduleHeldFlush(p: {
  creds: TwilioCreds
  callId: string
  heldSince: number
  urls: SpeakUrls
}): void {
  const flush = async () => {
    try {
      const flushed = await voiceCallSessionStore.flushHeld(
        p.callId,
        p.heldSince,
      )
      if (flushed.outcome === "play") {
        await playOnLine(
          p.creds,
          p.callId,
          flushed.played.filter(isSay),
          p.urls,
        )
      }
    } catch (err) {
      logger.warn({ err, callId: p.callId }, "voice: held text flush failed")
    }
  }
  const timer = setTimeout(() => {
    flush().catch(() => undefined)
  }, VOICE_HOLD_CAP_MS)
  timer.unref?.()
}

type DeliverArgs = Parameters<typeof deliver>[1]

/**
 * AudioCodes: the whole text is one item (LiveHub has no size cap) and never
 * held; a batch is pushed to the call's outbox and LiveHub plays it, the next
 * one following its `playFinished` (the batch's message id is the playbackId).
 * While a Get User Data question is pending, DTMF collection is switched on
 * before the speech.
 */
async function deliverAudioCodes(
  callId: string,
  args: DeliverArgs,
): Promise<OutgoingSendResult> {
  const pending = args.awaitingStepAnswer === true
  const question = pending && args.stepQuestion === true
  const item: SayItem = {
    kind: "say",
    text: args.texts.join(" "),
    digitMap: buildDigitMap(args.quickReplies),
    ...(question ? { keypadAnswer: true } : {}),
    ...(pending && !question ? { pendingAnswer: true } : {}),
    ...(question || (pending && args.precedesStepQuestion === true)
      ? { promptPart: true }
      : {}),
  }
  if (pending && (await voiceCallSessionStore.setDtmfCollect(callId, true))) {
    try {
      await voiceAudioCodesLink.push(callId, [
        audiocodesConfig(AUDIOCODES_COLLECT_SESSION_PARAMS),
      ])
    } catch (err) {
      // Keep the flag honest: a later pending send must send the params.
      await voiceCallSessionStore.setDtmfCollect(callId, false).catch(() => {
        // best effort
      })
      throw err
    }
  }
  const playbackId = createId()
  const result = await voiceCallSessionStore.deliverItem(
    callId,
    item,
    args.conversationId,
    Date.now(),
    { playbackId },
  )
  if (result.outcome === "missing") {
    throw new VoiceCallEndedError()
  }
  if (result.outcome === "play") {
    await pushPlayed(callId, result.played, playbackId)
  }
  return { messageIds: [`${callId}:${args.messageId}`], sentCount: 1 }
}

/**
 * Speaks `texts` on the contact's live call, or queues them behind what is
 * already playing. No live call → {@link VoiceCallEndedError} (the caller is
 * gone; the send is dropped, never retried).
 *
 * Text before a Get User Data question in the same node
 * (`precedesStepQuestion`) is held, not spoken: the question's delivery then
 * speaks both in one answer-mode Gather, so nothing the caller types or says
 * falls between two documents. Held text whose question does not follow
 * within {@link VOICE_HOLD_CAP_MS} is spoken on its own.
 */
export async function deliver(
  ctx: Context<VoiceAuthValue>,
  args: {
    contact: OutgoingContact
    conversationId: string | null
    messageId: string
    texts: string[]
    quickReplies?: MessageButtonTemplate[]
    /** A Get User Data question is pending or about to be asked. */
    awaitingStepAnswer?: boolean
    /** With `awaitingStepAnswer`: this is the question's own prompt. */
    stepQuestion?: boolean
    /** With `awaitingStepAnswer`: text before the question in its node. */
    precedesStepQuestion?: boolean
  },
): Promise<OutgoingSendResult> {
  const inboxId = getVoiceInboxId(ctx)
  const callId = await voiceCallSessionStore.findActiveCallId(
    inboxId,
    args.contact.sourceId,
  )
  if (!callId) {
    throw new VoiceCallEndedError()
  }
  if (voiceProviderFromAuth(ctx.auth) === "audiocodes") {
    return await deliverAudioCodes(callId, args)
  }

  // Resolved before the store flips to "playing": a config or decrypt error
  // must not leave the session playing with nothing on the line.
  const creds = await twilioCredsFromAuth(ctx.auth)
  const baseUrl = voiceWebhookBaseUrl(ctx.auth, ctx.platform.appUrl)
  const urls = {
    gatherUrl: voiceTwilioUrl(baseUrl, inboxId, "gather"),
    nextUrl: voiceTwilioUrl(baseUrl, inboxId, "next"),
  }
  // A long text is spoken in parts so each call update stays under Twilio's
  // TwiML cap: the first part plays (or queues), the rest queue behind it
  // (the session is playing by then). Not atomic with other senders: a reply
  // from another job may land between two parts.
  // The quick-reply menu belongs to the last part, after the whole question.
  const parts = splitSpeech(
    args.texts.join(" "),
    TWILIO_UPDATE_TWIML_MAX_CHARS -
      speakTwiml({ texts: [""], ...urls, mode: "keypadAnswer" }).length,
  )
  const digitMap = buildDigitMap(args.quickReplies)
  // While a question is pending (or about to be asked) every part hears
  // speech and keeps whole key sequences, with a 1 s gap after it; only the
  // question's own last part then waits 5 s for the answer.
  const pending = args.awaitingStepAnswer === true
  const question = pending && args.stepQuestion === true
  const before = pending && !question && args.precedesStepQuestion === true
  const items = parts.map((text, i): SayItem => {
    const last = i === parts.length - 1
    return {
      kind: "say",
      text,
      digitMap: last ? digitMap : {},
      ...(question && last ? { keypadAnswer: true } : {}),
      ...(pending && !(question && last) ? { pendingAnswer: true } : {}),
      ...(before ? { held: true } : {}),
      ...(question || before ? { promptPart: true } : {}),
    }
  })
  for (const item of items) {
    const now = Date.now()
    const result = await voiceCallSessionStore.deliverItem(
      callId,
      item,
      args.conversationId,
      now,
    )
    if (result.outcome === "missing") {
      throw new VoiceCallEndedError()
    }
    // The first held item of a hold arms the cap.
    if (result.outcome === "held" && result.heldSince === now) {
      scheduleHeldFlush({ creds, callId, heldSince: now, urls })
    }
    // Normally only the first part plays (with any held text in front of
    // it); a later one does when playback drained in between, and then it
    // must be put on the line too.
    if (
      result.outcome === "play" &&
      (await playOnLine(creds, callId, result.played.filter(isSay), urls)) ===
        "callEnded"
    ) {
      throw new VoiceCallEndedError()
    }
  }

  return { messageIds: [`${callId}:${args.messageId}`], sentCount: 1 }
}

/** Flow-step buttons as postback quick replies, encoded like Messenger's. */
const stepButtonsAsQuickReplies = (props: {
  flowId: string
  flowVersionId?: string
  buttons: ButtonStepProps[] | undefined
  metadata?: MetadataPayload
}): MessageButtonTemplate[] =>
  (props.buttons ?? []).map((button) => ({
    id: button.id,
    label: button.label,
    buttonType: "postback" as const,
    postback: encodeButtonPayload({
      flowId: props.flowId,
      flowVersionId: props.flowVersionId,
      buttonId: button.id,
      broadcastId: extractMetadata("broadcastId", props.metadata),
      sequenceStepId: extractMetadata("sequenceStepId", props.metadata),
    }),
  }))

export const sendMessage: MessageHandlers<VoiceAuthValue>["sendMessage"] =
  async ({ ctx, data }) => {
    const text = data.message.text?.trim()
    if (!text) {
      logger.debug(
        { messageId: data.message.id },
        "voice: skipping a message without text",
      )
      return { messageIds: [], sentCount: 0 }
    }
    return await deliver(ctx, {
      contact: data.contact,
      conversationId: data.message.conversationId,
      messageId: data.message.id,
      texts: [text],
      quickReplies: data.quickReplies,
    })
  }

export const sendFlowStep: MessageHandlers<VoiceAuthValue>["sendFlowStep"] =
  async ({ ctx, data }) => {
    const { step } = data
    let text: string
    let buttons: ButtonStepProps[] | undefined
    switch (step.stepType) {
      case stepTypes.enum.sendText:
        text = step.text
        buttons = step.buttons
        break
      case stepTypes.enum.sendQuickReply:
        text = step.message
        buttons = step.buttons
        break
      default:
        logger.debug(
          { stepType: step.stepType, flowId: data.flowId },
          "voice: skipping a flow step that cannot be spoken",
        )
        return { messageIds: [], sentCount: 0 }
    }

    const spoken = text?.trim()
    if (!spoken) {
      logger.debug(
        { stepType: step.stepType, flowId: data.flowId },
        "voice: skipping a flow step without text",
      )
      return { messageIds: [], sentCount: 0 }
    }

    return await deliver(ctx, {
      contact: data.contact,
      conversationId: null,
      messageId: createId(),
      texts: [spoken],
      awaitingStepAnswer: data.awaitingStepAnswer === true,
      stepQuestion: data.stepQuestion === true,
      precedesStepQuestion: data.precedesStepQuestion === true,
      quickReplies: [
        ...stepButtonsAsQuickReplies({
          flowId: data.flowId,
          flowVersionId: data.flowVersionId,
          buttons,
          metadata: data.metadata,
        }),
        ...(data.quickReplies ?? []),
      ],
    })
  }
