import { voiceCallSessionStore } from "@chatbotx.io/redis"
import { type ContextQueue, SdkException } from "@chatbotx.io/sdk"
import { logger } from "../lib/logger"
import { type VoiceInboundPayload, voiceContactSourceId } from "../schema"
import {
  hangupTwiml,
  LISTEN_WINDOW_MS,
  listenTwiml,
  type SpeakMode,
  speakGatherUrl,
  speakModeFor,
  speakTwiml,
} from "../twilio/twiml"
import { type VoiceTwilioAction, voiceTwilioUrl } from "../twilio/urls"

/** `X-Twilio-Signature` did not match; the route answers 403. */
export class TwilioSignatureError extends SdkException {
  constructor() {
    super("Invalid Twilio signature", "TWILIO_SIGNATURE_INVALID", 403)
    this.name = "TwilioSignatureError"
  }
}

export type VoiceTwilioConfig = {
  inboxId: string
  workspaceId: string
  /** The integration row's webhook base (`auth.webhookBaseUrl` or fallback). */
  baseUrl: string
  /**
   * Checks `X-Twilio-Signature` for `url` + form params. Injected by the
   * caller so `node:crypto` (`@chatbotx.io/integration-voice/signature`)
   * stays out of this module, which the builder router graph reaches
   * (AGENTS.md invariant 25).
   */
  verifySignature: (url: string, params: Record<string, string>) => boolean
}

/** What the builder route passes as `handleRequest`'s `config`. */
export type VoiceTwilioRequestConfig = VoiceTwilioConfig & {
  action: VoiceTwilioAction
  now?: number
  loadPendingChallenge: (conversationId: string) => Promise<boolean>
}

type ListenMode = "quickReply" | "keypadAnswer" | "speech"

type Session = NonNullable<
  Awaited<ReturnType<typeof voiceCallSessionStore.get>>
>

/** Confidence-0 recognitions this soon after an interrupting update are noise. */
const SPURIOUS_SPEECH_WINDOW_MS = 2000
/** No outgoing message for this long with nothing pending → hang up. */
const IDLE_HANGUP_MS = 10_000
/** Re-prompts of a pending question on silence before the call hangs up. */
const MAX_REPROMPTS = 2
/** A pending quick-reply menu keeps the call listening at most this long. */
const PENDING_HANGUP_MS = 60_000
/** "Playing" with no outgoing activity this long means a failed update. */
const STALE_PLAYING_MS = 15_000

const TERMINAL_CALL_STATUSES = new Set([
  "completed",
  "failed",
  "busy",
  "no-answer",
  "canceled",
])

type HandleTwilioWebhookProps = {
  action: VoiceTwilioAction
  params: Record<string, string>
  config: VoiceTwilioConfig
  queue: ContextQueue
  now: number
  loadPendingChallenge: (conversationId: string) => Promise<boolean>
  /**
   * The speak document a `gather` came from (its action URL's `?m=` tag);
   * absent for a listen block and the other actions.
   */
  speakMode?: SpeakMode
}

/**
 * The Twilio call state machine. Returns the TwiML to answer with (`""` for
 * the status callback). Every action first checks the request signature.
 */
export async function handleTwilioWebhook(
  p: HandleTwilioWebhookProps,
): Promise<string> {
  const urlFor = (action: VoiceTwilioAction) =>
    voiceTwilioUrl(p.config.baseUrl, p.config.inboxId, action)

  // Twilio signs the full URL, so a tagged gather URL is checked with its tag.
  const signedUrl = p.speakMode
    ? speakGatherUrl(urlFor(p.action), p.speakMode)
    : urlFor(p.action)
  if (!p.config.verifySignature(signedUrl, p.params)) {
    throw new TwilioSignatureError()
  }

  const callId = p.params.CallSid
  if (!callId) {
    throw new SdkException("Missing CallSid", "TWILIO_MISSING_CALL_SID", 400)
  }

  const ctx: Ctx = { ...p, callId, urlFor }
  switch (p.action) {
    case "voice":
      return await onVoice(ctx)
    case "gather":
      return await onGather(ctx)
    case "next":
      return await onNext(ctx)
    case "silence":
      return await onSilence(ctx)
    case "status":
      return await onStatus(ctx)
    default:
      throw new SdkException(`Unknown voice action ${String(p.action)}`)
  }
}

type Ctx = HandleTwilioWebhookProps & {
  callId: string
  urlFor: (action: VoiceTwilioAction) => string
  /** Memoised `loadPendingChallenge` for this request. */
  pendingChallenge?: Promise<boolean>
}

const callerFrom = (params: Record<string, string>): string | null =>
  params.From ? params.From : null

const enqueueInbound = async (
  ctx: Ctx,
  name: "incomingMessage" | "voiceCallStarted",
  payload: VoiceInboundPayload,
) =>
  await ctx.queue.add(name, {
    type: name,
    data: {
      integrationType: "voice",
      integrationIdentifier: ctx.config.inboxId,
      payload,
    },
  })

const hasMenu = (session: Pick<Session, "digitMap">) =>
  Object.keys(session.digitMap).length > 0

/** Whether a Get User Data question is pending; read at most once per request. */
const hasPendingChallenge = (
  ctx: Ctx,
  session: Pick<Session, "conversationId">,
): Promise<boolean> => {
  const { conversationId } = session
  if (!conversationId) {
    return Promise.resolve(false)
  }
  ctx.pendingChallenge ??= ctx.loadPendingChallenge(conversationId)
  return ctx.pendingChallenge
}

/**
 * A pending Get User Data question wins (keys until `#`, spec §5.1.4): a
 * single digit that maps to a quick reply is still honoured by `gather`.
 */
const modeFor = (p: { menu: boolean; challenge: boolean }): ListenMode => {
  if (p.challenge) {
    return "keypadAnswer"
  }
  return p.menu ? "quickReply" : "speech"
}

const listenModeFor = async (ctx: Ctx, session: Session): Promise<ListenMode> =>
  modeFor({
    menu: hasMenu(session),
    challenge: await hasPendingChallenge(ctx, session),
  })

const listen = (ctx: Ctx, mode: ListenMode) =>
  listenTwiml({
    gatherUrl: ctx.urlFor("gather"),
    silenceUrl: ctx.urlFor("silence"),
    mode,
  })

/**
 * Submits an answer given before the question's challenge existed (see
 * `heldAnswer`). Taken atomically, so it is submitted once; called when a
 * webhook sees the challenge, and when the call ends (the worker then routes
 * it like any late input: stored, and answering only a pending question).
 */
const flushHeldAnswer = async (ctx: Ctx): Promise<boolean> => {
  const raw = await voiceCallSessionStore.takeHeldAnswer(ctx.callId)
  if (!raw) {
    return false
  }
  let payload: VoiceInboundPayload
  try {
    payload = JSON.parse(raw) as VoiceInboundPayload
  } catch (err) {
    logger.warn({ err, callId: ctx.callId }, "voice: unreadable held answer")
    return false
  }
  await enqueueInbound(ctx, "incomingMessage", payload)
  await voiceCallSessionStore.clearInputExpectation(ctx.callId)
  return true
}

/**
 * Answers with a hang up and records it, so a webhook racing this one (a key
 * pressed as the call ends) hangs up too instead of keeping the call open.
 * An answer still held is submitted first, never dropped.
 */
const hangUp = async (ctx: Ctx): Promise<string> => {
  await flushHeldAnswer(ctx)
  await voiceCallSessionStore.markHangingUp(ctx.callId)
  return hangupTwiml()
}

/**
 * Speaks the next queued batch, or goes back to listening when it is empty.
 * Held pre-question text is part of the batch once its hold cap has passed,
 * or at once with `forceHeld` (silence: nothing else will release it).
 */
const resumeFromQueue = async (
  ctx: Ctx,
  opts: { forceHeld?: boolean } = {},
): Promise<string> => {
  const next = await voiceCallSessionStore.takeNext(ctx.callId, ctx.now, {
    forceHeld: opts.forceHeld,
  })
  // Gone, or a hang up was already handed to Twilio (takeNext marks a popped
  // hang up itself).
  if (!next || next.hangingUp) {
    return hangupTwiml()
  }
  if (next.done) {
    const session = await voiceCallSessionStore.get(ctx.callId)
    if (!session) {
      return hangupTwiml()
    }
    // The challenge read the listen mode needs anyway also releases an
    // answer held from before the question was written.
    const challenge = await hasPendingChallenge(ctx, session)
    const flushed =
      challenge && session.heldAnswer !== null && (await flushHeldAnswer(ctx))
    return listen(
      ctx,
      modeFor({ menu: flushed ? false : hasMenu(session), challenge }),
    )
  }
  const texts = next.items.flatMap((item) =>
    item.kind === "say" && item.text ? [item.text] : [],
  )
  if (next.items.at(-1)?.kind === "hangup") {
    return hangupTwiml(texts.length > 0 ? { text: texts.join(" ") } : undefined)
  }
  // The batch's last say decides how input is gathered: a question's prompt
  // waits 5 s for the answer, anything else spoken while a question is
  // pending hears speech with a 1 s gap, the rest submits the first key. The
  // flags ride on the queued items, so no database read is needed here.
  const lastSay = next.items.findLast((item) => item.kind === "say")
  return speakTwiml({
    texts,
    gatherUrl: ctx.urlFor("gather"),
    nextUrl: ctx.urlFor("next"),
    mode: lastSay?.kind === "say" ? speakModeFor(lastSay) : "quickReply",
  })
}

async function onVoice(ctx: Ctx): Promise<string> {
  const from = callerFrom(ctx.params)
  const created = await voiceCallSessionStore.create({
    provider: "twilio",
    callId: ctx.callId,
    workspaceId: ctx.config.workspaceId,
    inboxId: ctx.config.inboxId,
    contactSourceId: voiceContactSourceId({ from, callId: ctx.callId }),
  })
  if (created === "created") {
    try {
      await enqueueInbound(ctx, "voiceCallStarted", {
        kind: "callStarted",
        provider: "twilio",
        callId: ctx.callId,
        from,
        to: ctx.params.To ?? "",
        at: ctx.now,
      })
    } catch (err) {
      // Without the job nobody answers: drop the session so Twilio's retry
      // (or the caller's redial) starts the call over.
      await voiceCallSessionStore.end(ctx.callId)
      throw err
    }
  } else {
    // Re-entry for a call that is already ending.
    const session = await voiceCallSessionStore.get(ctx.callId)
    if (session?.hangingUp) {
      return hangupTwiml()
    }
  }
  return listen(ctx, "speech")
}

const payloadBase = (ctx: Ctx) => ({
  provider: "twilio" as const,
  callId: ctx.callId,
  from: callerFrom(ctx.params),
  at: ctx.now,
})

let warnedMissingFinishedOnKey = false

/**
 * Whether `#` ended this Gather. Twilio sends `FinishedOnKey` on every DTMF
 * gather (confirmed from real Call Events: `#` when `#` ended it, empty when
 * `numDigits` or the timeout did). Defensive only: if the parameter is ever
 * missing, a Gather from the question's answer-mode document counts as
 * finished (its keys are the answer, as before the key buffer existed) and
 * one from any other document does not; a warning is logged once.
 */
const endedOnHash = (ctx: Ctx): boolean => {
  const key = ctx.params.FinishedOnKey
  if (key !== undefined) {
    return key === "#"
  }
  if (!warnedMissingFinishedOnKey) {
    warnedMissingFinishedOnKey = true
    logger.warn(
      { callId: ctx.callId },
      "voice: Twilio gather without FinishedOnKey; falling back to the speak mode",
    )
  }
  return ctx.speakMode === "keypadAnswer"
}

/** A complete answer (not a quick-reply choice) to a Get User Data question. */
const isAnswer = (payload: VoiceInboundPayload): boolean =>
  payload.kind === "speech" ||
  (payload.kind === "digits" && payload.quickReplyPostback === null)

/**
 * Keys while a Get User Data question is pending. An answer may be typed
 * across several documents (a key ends the current one), so keys not ended
 * by `#` are kept in the session's key buffer, from any document (listen
 * blocks included), and submitted with the rest of the answer only when `#`
 * ends it. A partial answer is never submitted on its own: silence re-prompts
 * the question and drops it (the caller starts over).
 * `#` is detected with Twilio's `FinishedOnKey` request parameter (see
 * {@link endedOnHash}). A lone digit mapped to a quick reply, with nothing
 * buffered and not ended by `#`, still picks that reply. Null: the keys were
 * buffered, nothing to submit yet.
 */
const keypadAnswerPayload = async (
  ctx: Ctx,
  session: Session,
  digits: string,
): Promise<VoiceInboundPayload | null> => {
  const finishedOnHash = endedOnHash(ctx)
  const postback =
    !finishedOnHash && session.keyBuffer === "" && digits.length === 1
      ? session.digitMap[digits]
      : undefined
  if (postback) {
    return {
      kind: "digits",
      ...payloadBase(ctx),
      digits,
      quickReplyPostback: postback,
    }
  }
  if (finishedOnHash) {
    const buffered = await voiceCallSessionStore.takeKeys(ctx.callId)
    return {
      kind: "digits",
      ...payloadBase(ctx),
      digits: `${buffered}${digits}`,
      quickReplyPostback: null,
    }
  }
  await voiceCallSessionStore.appendKeys(ctx.callId, digits)
  return null
}

/** The inbound payload for a gather, or null when the input is ignored. */
const gatherPayload = (
  ctx: Ctx,
  session: Session,
  challenge: boolean,
): VoiceInboundPayload | null => {
  const base = payloadBase(ctx)
  const digits = ctx.params.Digits?.trim()
  if (digits) {
    // A single digit mapped to a quick reply wins; otherwise a pending Get
    // User Data question takes the keys as its answer. Only with no question
    // pending is an unmapped menu key ignored.
    const postback = digits.length === 1 ? session.digitMap[digits] : undefined
    if (postback) {
      return { kind: "digits", ...base, digits, quickReplyPostback: postback }
    }
    if (!challenge && digits.length === 1 && hasMenu(session)) {
      return null
    }
    return { kind: "digits", ...base, digits, quickReplyPostback: null }
  }

  const text = ctx.params.SpeechResult?.trim()
  if (!text) {
    return null
  }
  if (
    ctx.params.Confidence === "0" &&
    ctx.now - session.lastInterruptAt < SPURIOUS_SPEECH_WINDOW_MS
  ) {
    logger.debug({ callId: ctx.callId }, "voice: dropping spurious speech")
    return null
  }
  const confidence = Number(ctx.params.Confidence ?? "0")
  return {
    kind: "speech",
    ...base,
    text,
    confidence: Number.isFinite(confidence) ? confidence : 0,
  }
}

async function onGather(ctx: Ctx): Promise<string> {
  const first = await voiceCallSessionStore.get(ctx.callId)
  // A hang up was already handed to Twilio: the input answers nothing.
  if (!first || first.hangingUp) {
    return hangupTwiml()
  }
  const challenge = await hasPendingChallenge(ctx, first)
  // Re-read after the database call: a racing /next may have handed a hang up
  // to Twilio meanwhile.
  const session = await voiceCallSessionStore.get(ctx.callId)
  if (!session || session.hangingUp) {
    return hangupTwiml()
  }

  // The question was written meanwhile: an answer held from before goes now,
  // ahead of this input.
  const flushed =
    challenge && session.heldAnswer !== null && (await flushHeldAnswer(ctx))
  // `expectingAnswer`: a part of the question's node is on the line but the
  // Get User Data step has not written its challenge yet (the early window).
  // Keys are collected the same way as when the challenge exists.
  const early = !challenge && session.expectingAnswer && !flushed
  const digits = ctx.params.Digits?.trim()
  const payload =
    digits && (challenge || early)
      ? await keypadAnswerPayload(ctx, session, digits)
      : gatherPayload(ctx, session, challenge)
  if (payload) {
    // An answer completed before the challenge exists would route nowhere:
    // hold it until a webhook sees the challenge (or the call ends). If one
    // is already held, this one goes straight to the worker instead.
    const held =
      early &&
      isAnswer(payload) &&
      (await voiceCallSessionStore.holdAnswer(
        ctx.callId,
        JSON.stringify(payload),
      ))
    if (!held) {
      await enqueueInbound(ctx, "incomingMessage", payload)
    }
    // Answered: the menu and the pending window no longer apply (§6.4).
    await voiceCallSessionStore.clearInputExpectation(ctx.callId)
  }

  // Input while speaking (a key barge-in, or an answer given during or just
  // after a question's prompt) ended the current speak document; carry on
  // with whatever is queued behind it. Only speech accepted by gatherPayload
  // counts: the spurious recognition Twilio posts after a live update must
  // not pop the queue into a response Twilio discards.
  if (session.playing && (ctx.params.Digits || payload?.kind === "speech")) {
    return await resumeFromQueue(ctx)
  }
  return listen(
    ctx,
    modeFor({ menu: payload || flushed ? false : hasMenu(session), challenge }),
  )
}

async function onNext(ctx: Ctx): Promise<string> {
  return await resumeFromQueue(ctx)
}

async function onSilence(ctx: Ctx): Promise<string> {
  const session = await voiceCallSessionStore.get(ctx.callId)
  if (!session || session.hangingUp) {
    return hangupTwiml()
  }

  if (session.playing) {
    // A failed (non-21220) update leaves "playing" set with nothing on the
    // line; after a while treat it as finished playback.
    if (ctx.now - session.lastOutgoingAt > STALE_PLAYING_MS) {
      return await resumeFromQueue(ctx)
    }
    return listen(ctx, await listenModeFor(ctx, session))
  }

  // Pre-question text still held (its question never came, and the cap
  // timer did not release it): speak it now.
  if (session.held.length > 0) {
    return await resumeFromQueue(ctx, { forceHeld: true })
  }

  const menu = hasMenu(session)
  const challenge = await hasPendingChallenge(ctx, session)
  const mode = modeFor({ menu, challenge })

  if (
    challenge &&
    session.heldAnswer !== null &&
    (await flushHeldAnswer(ctx))
  ) {
    return listen(ctx, modeFor({ menu: false, challenge }))
  }

  if (challenge) {
    return await repromptOrHangUp(ctx, mode)
  }

  if (menu) {
    // The window starts with the listen block this first silence ends (one
    // LISTEN_WINDOW_MS ago), never before the last outgoing message, so the
    // caller is listened to for 60 s in total, not 60 s plus the first block.
    let since = session.pendingSince
    if (since === null || since < session.lastOutgoingAt) {
      since = Math.max(session.lastOutgoingAt, ctx.now - LISTEN_WINDOW_MS)
      await voiceCallSessionStore.setPending(ctx.callId, since)
    }
    return ctx.now - since >= PENDING_HANGUP_MS
      ? await hangUp(ctx)
      : listen(ctx, mode)
  }

  if (session.pendingSince !== null) {
    await voiceCallSessionStore.setPending(ctx.callId, null)
  }
  const lastActivity = Math.max(session.lastOutgoingAt, session.startedAt)
  const idle =
    session.queue.length === 0 && ctx.now - lastActivity >= IDLE_HANGUP_MS
  return idle ? await hangUp(ctx) : listen(ctx, mode)
}

/**
 * Silence while a question is pending (no input for a listen block after
 * the prompt): the question's prompt (instruction + question, as last
 * spoken) is spoken again in answer mode, at most {@link MAX_REPROMPTS}
 * times; the next silence hangs up. A partial key buffer is dropped, never
 * submitted. With no recorded prompt the call just keeps listening, within
 * the same count.
 */
async function repromptOrHangUp(ctx: Ctx, mode: ListenMode): Promise<string> {
  const r = await voiceCallSessionStore.reprompt(
    ctx.callId,
    MAX_REPROMPTS,
    ctx.now,
  )
  switch (r.outcome) {
    case "speak":
      return speakTwiml({
        texts: r.texts,
        gatherUrl: ctx.urlFor("gather"),
        nextUrl: ctx.urlFor("next"),
        mode: "keypadAnswer",
      })
    case "listen":
      return listen(ctx, mode)
    case "exhausted":
      return await hangUp(ctx)
    default:
      return hangupTwiml()
  }
}

async function onStatus(ctx: Ctx): Promise<string> {
  if (TERMINAL_CALL_STATUSES.has(ctx.params.CallStatus ?? "")) {
    // An answer still held is submitted, not dropped with the session.
    // A question left pending is not settled here: an answer to it may still
    // be on its way to the worker. The contact's next call settles it at its
    // start (processVoiceCallStarted).
    await flushHeldAnswer(ctx)
    await voiceCallSessionStore.end(ctx.callId)
  }
  return ""
}
