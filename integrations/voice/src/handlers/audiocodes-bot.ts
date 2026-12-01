import {
  AUDIOCODES_BASE_SESSION_PARAMS,
  AUDIOCODES_COLLECT_OFF_PARAMS,
  AUDIOCODES_CONFIG_ACK,
  audiocodesConfig,
  audiocodesHangup,
  audiocodesMessage,
  type VoiceCallSession,
  voiceAudioCodesLink,
  voiceCallSessionStore,
} from "@chatbotx.io/redis"
import type { ContextQueue } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { pushPlayed } from "../audiocodes/push"
import { logger } from "../lib/logger"
import { type VoiceInboundPayload, voiceContactSourceId } from "../schema"
import {
  hasMenu,
  IDLE_HANGUP_MS,
  isAnswer,
  keypadDecision,
  MAX_REPROMPTS,
  PENDING_HANGUP_MS,
  VOICE_CALL_FALLBACK_TEXT,
} from "./call-rules"

/**
 * LiveHub sends `noUserInput` this long after playback ends with no input
 * (`userNoInputTimeoutMS`), and again every timeout: it plays the part of
 * Twilio's listen window.
 */
export const AUDIOCODES_NO_INPUT_MS =
  AUDIOCODES_BASE_SESSION_PARAMS.userNoInputTimeoutMS

export type AudioCodesActivityIn = {
  type: string
  name?: string
  text?: string
  value?: unknown
  parameters?: Record<string, unknown>
}

export type HandleAudioCodesActivitiesProps = {
  workspaceId: string
  /** The LiveHub conversation id, used as the call id. */
  conversationId: string
  activities: AudioCodesActivityIn[]
  queue: ContextQueue
  now: number
  loadPendingChallenge: (conversationId: string) => Promise<boolean>
  /** Builder-side: callee → inboxId (resolveAudioCodesInbox over the workspace's rows). */
  resolveInbox: (callee: string | null) => Promise<string | null>
  /** True when the workspace is frozen: input is ignored and the call is hung up. */
  frozen: boolean
}

type Session = VoiceCallSession

type Ctx = Omit<HandleAudioCodesActivitiesProps, "activities"> & {
  callId: string
  /** The inbound payload's `at`: unique per activity of one request. */
  at: number
  /** Memoised `loadPendingChallenge` for this activity. */
  pendingChallenge?: Promise<boolean>
}

const stringParam = (
  parameters: Record<string, unknown> | undefined,
  key: string,
): string | null => {
  const value = parameters?.[key]
  return typeof value === "string" && value !== "" ? value : null
}

/** The caller's number as `voiceContactSourceId` stored it (null when withheld). */
const callerOf = (session: Pick<Session, "contactSourceId">): string | null =>
  session.contactSourceId.startsWith("anonymous:")
    ? null
    : session.contactSourceId

const enqueueInbound = async (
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

const push = (
  callId: string,
  activities: Parameters<typeof voiceAudioCodesLink.push>[1],
) => voiceAudioCodesLink.push(callId, activities)

/** Whether a Get User Data question is pending; read at most once per activity. */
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
 * Submits an answer given before the question's challenge existed (see
 * `heldAnswer`). Taken atomically, so it is submitted once.
 */
const flushHeldAnswer = async (
  queue: ContextQueue,
  callId: string,
  inboxId: string,
): Promise<boolean> => {
  const raw = await voiceCallSessionStore.takeHeldAnswer(callId)
  if (!raw) {
    return false
  }
  let payload: VoiceInboundPayload
  try {
    payload = JSON.parse(raw) as VoiceInboundPayload
  } catch (err) {
    logger.warn({ err, callId }, "voice: unreadable held answer")
    return false
  }
  await enqueueInbound(queue, inboxId, "incomingMessage", payload)
  await voiceCallSessionStore.clearInputExpectation(callId)
  return true
}

/** An answer was accepted: DTMF collection is no longer needed. */
const collectOff = async (callId: string): Promise<void> => {
  if (await voiceCallSessionStore.setDtmfCollect(callId, false)) {
    await push(callId, [audiocodesConfig(AUDIOCODES_COLLECT_OFF_PARAMS)])
  }
}

/**
 * Ends the call from our side: an answer still held is submitted first, the
 * session is marked hanging up (later input routes nothing), then LiveHub is
 * told to hang up (after what it is playing).
 */
const hangUp = async (ctx: Ctx, session: Session): Promise<void> => {
  await flushHeldAnswer(ctx.queue, ctx.callId, session.inboxId)
  await voiceCallSessionStore.markHangingUp(ctx.callId)
  await push(ctx.callId, [audiocodesHangup()])
}

/**
 * Handles one POST of LiveHub Bot API activities, in order. Everything we
 * say goes out as frames pushed to the call's outbox (`voiceAudioCodesLink`).
 */
export async function handleAudioCodesActivities(
  p: HandleAudioCodesActivitiesProps,
): Promise<void> {
  const { activities, ...rest } = p
  const base = { ...rest, callId: p.conversationId }

  if (p.frozen) {
    const session = await voiceCallSessionStore.get(base.callId)
    if (session && !session.hangingUp) {
      await hangUp({ ...base, at: p.now }, session)
    } else if (
      activities.some((a) => a.type === "event" && a.name === "noUserInput")
    ) {
      // No session, or one already hanging up: the earlier hangup frame may
      // have been lost (a barge-in discards it). LiveHub sends noUserInput
      // only on a live call, so re-send it.
      await push(base.callId, [audiocodesHangup()])
    }
    return
  }

  for (const [index, activity] of activities.entries()) {
    const ctx: Ctx = { ...base, at: p.now + index }
    await handleActivity(ctx, activity)
  }
}

async function handleActivity(
  ctx: Ctx,
  activity: AudioCodesActivityIn,
): Promise<void> {
  if (activity.type === "message") {
    await onSpeech(ctx, activity)
    return
  }
  if (activity.type === "event") {
    switch (activity.name) {
      case "start":
        await onStart(ctx, activity)
        return
      case "DTMF":
        await onDtmf(ctx, activity)
        return
      case "playFinished":
        await onPlayFinished(ctx, activity)
        return
      case "noUserInput":
        await onNoUserInput(ctx)
        return
      default:
        break
    }
  }
  logger.debug(
    { callId: ctx.callId, type: activity.type, name: activity.name },
    "voice: ignoring audiocodes activity",
  )
}

async function onStart(
  ctx: Ctx,
  activity: AudioCodesActivityIn,
): Promise<void> {
  const callee = stringParam(activity.parameters, "callee")
  const caller = stringParam(activity.parameters, "caller")
  // Log every start: PSTN callees to LiveHub-bought numbers are E.164; other
  // routes (SIP trunk / BYOC) are unobserved.
  logger.info(
    {
      workspaceId: ctx.workspaceId,
      conversationId: ctx.conversationId,
      callee,
    },
    "voice: audiocodes call start",
  )
  const inboxId = await ctx.resolveInbox(callee)
  if (!inboxId) {
    await push(ctx.callId, [
      audiocodesMessage(createId(), VOICE_CALL_FALLBACK_TEXT),
      audiocodesHangup(),
    ])
    return
  }
  const created = await voiceCallSessionStore.create({
    provider: "audiocodes",
    callId: ctx.callId,
    workspaceId: ctx.workspaceId,
    inboxId,
    contactSourceId: voiceContactSourceId({ from: caller, callId: ctx.callId }),
  })
  if (created !== "created") {
    return
  }
  try {
    await enqueueInbound(ctx.queue, inboxId, "voiceCallStarted", {
      kind: "callStarted",
      provider: "audiocodes",
      callId: ctx.callId,
      from: caller,
      to: callee ?? "",
      at: ctx.now,
    })
  } catch (err) {
    // Without the job nobody answers: drop the session so a retried start
    // begins the call over.
    await voiceCallSessionStore.end(ctx.callId)
    throw err
  }
}

/**
 * Reads the session for input, with the pending-challenge read in between
 * (like Twilio's `onGather`): null when the call is gone or hanging up, also
 * when a hang up was handed over during the database read.
 */
async function inputSession(
  ctx: Ctx,
): Promise<{ session: Session; challenge: boolean } | null> {
  const first = await voiceCallSessionStore.get(ctx.callId)
  if (!first || first.hangingUp) {
    return null
  }
  const challenge = await hasPendingChallenge(ctx, first)
  const session = await voiceCallSessionStore.get(ctx.callId)
  if (!session || session.hangingUp) {
    return null
  }
  return { session, challenge }
}

/**
 * Routes an accepted input as Twilio's `onGather` does: an answer completed
 * before the challenge exists (`early`) is held until something sees the
 * challenge; anything else goes to the worker. Either way the menu and the
 * pending window are cleared and DTMF collection goes off.
 */
async function routePayload(
  ctx: Ctx,
  session: Session,
  payload: VoiceInboundPayload,
  early: boolean,
): Promise<void> {
  const held =
    early &&
    isAnswer(payload) &&
    (await voiceCallSessionStore.holdAnswer(
      ctx.callId,
      JSON.stringify(payload),
    ))
  if (!held) {
    await enqueueInbound(ctx.queue, session.inboxId, "incomingMessage", payload)
  }
  await voiceCallSessionStore.clearInputExpectation(ctx.callId)
  await collectOff(ctx.callId)
}

/** Flushes an answer held from the early window once the challenge exists. */
const flushIfChallenged = async (
  ctx: Ctx,
  session: Session,
  challenge: boolean,
): Promise<boolean> =>
  challenge &&
  session.heldAnswer !== null &&
  (await flushHeldAnswer(ctx.queue, ctx.callId, session.inboxId))

const payloadBase = (ctx: Ctx, session: Session) => ({
  provider: "audiocodes" as const,
  callId: ctx.callId,
  from: callerOf(session),
  at: ctx.at,
})

async function onSpeech(
  ctx: Ctx,
  activity: AudioCodesActivityIn,
): Promise<void> {
  const text = activity.text?.trim()
  if (!text) {
    return
  }
  const input = await inputSession(ctx)
  if (!input) {
    return
  }
  const { session, challenge } = input
  const flushed = await flushIfChallenged(ctx, session, challenge)
  const early = !challenge && session.expectingAnswer && !flushed
  await routePayload(
    ctx,
    session,
    {
      kind: "speech",
      ...payloadBase(ctx, session),
      text,
      confidence: Number(activity.parameters?.confidence) || 0,
    },
    early,
  )
}

/**
 * Digits with no question pending or about to be asked (Twilio's
 * `gatherPayload` rules): a single digit mapped to a quick reply picks it; an
 * unmapped single digit while a menu is pending is ignored; anything else is
 * a stray digits message.
 */
const strayDigitsPayload = (
  ctx: Ctx,
  session: Session,
  digits: string,
): VoiceInboundPayload | null => {
  if (!digits) {
    return null
  }
  const base = payloadBase(ctx, session)
  const postback = digits.length === 1 ? session.digitMap[digits] : undefined
  if (postback) {
    return { kind: "digits", ...base, digits, quickReplyPostback: postback }
  }
  if (digits.length === 1 && hasMenu(session)) {
    return null
  }
  return { kind: "digits", ...base, digits, quickReplyPostback: null }
}

/**
 * Keys while a question is pending or about to be asked: see
 * {@link keypadDecision}. Twilio has a counterpart (`keypadAnswerPayload` in
 * twilio-webhook.ts): it differs on purpose (the `#` comes in the DTMF value
 * here, `FinishedOnKey` there); mirror any change. Null when the keys were buffered, or when a lone
 * `#` ends an empty answer.
 */
const keypadAnswerPayload = async (
  ctx: Ctx,
  session: Session,
  digits: string,
  finishedOnHash: boolean,
): Promise<VoiceInboundPayload | null> => {
  const decision = keypadDecision({ session, digits, finishedOnHash })
  switch (decision.kind) {
    case "quickReply":
      return {
        kind: "digits",
        ...payloadBase(ctx, session),
        digits,
        quickReplyPostback: decision.postback,
      }
    case "submit": {
      const all = `${await voiceCallSessionStore.takeKeys(ctx.callId)}${digits}`
      if (!all) {
        return null
      }
      return {
        kind: "digits",
        ...payloadBase(ctx, session),
        digits: all,
        quickReplyPostback: null,
      }
    }
    default:
      await voiceCallSessionStore.appendKeys(ctx.callId, digits)
      return null
  }
}

/**
 * A DTMF value: one key (per-key mode), or a collected value while collect
 * is on, ending in `#` when `#` submitted it and without it when the
 * inter-digit timeout did (POC #10, #11).
 */
async function onDtmf(ctx: Ctx, activity: AudioCodesActivityIn): Promise<void> {
  const input = await inputSession(ctx)
  if (!input) {
    return
  }
  const { session, challenge } = input
  // LiveHub ignores keys after a collected value for ~15 s unless the bot
  // answers; an empty config counts as an answer (POC #12).
  if (session.dtmfCollect) {
    await push(ctx.callId, [AUDIOCODES_CONFIG_ACK])
  }
  const value = typeof activity.value === "string" ? activity.value.trim() : ""
  const finishedOnHash = value.endsWith("#")
  const digits = value.replaceAll("#", "")

  const flushed = await flushIfChallenged(ctx, session, challenge)
  const early = !challenge && session.expectingAnswer && !flushed
  const payload =
    challenge || early
      ? await keypadAnswerPayload(ctx, session, digits, finishedOnHash)
      : strayDigitsPayload(ctx, session, digits)
  if (payload) {
    await routePayload(ctx, session, payload, early)
  }
}

/**
 * The message we pushed finished (any status: finished, aborted by a key or
 * speech, ignored). Only the current playback moves the queue: a stale id
 * (the message a key aborted before a newer one went out) changes nothing.
 */
async function onPlayFinished(
  ctx: Ctx,
  activity: AudioCodesActivityIn,
): Promise<void> {
  const value = activity.value as { playbackId?: unknown } | undefined
  const finished = value?.playbackId
  if (typeof finished !== "string" || finished === "") {
    return
  }
  const session = await voiceCallSessionStore.get(ctx.callId)
  if (!session || session.hangingUp || session.playbackId !== finished) {
    return
  }
  const playbackId = createId()
  const next = await voiceCallSessionStore.takeNext(ctx.callId, ctx.now, {
    finishedPlaybackId: finished,
    playbackId,
  })
  if (!next || next.hangingUp || next.stale) {
    return
  }
  if (next.done) {
    const challenge = await hasPendingChallenge(ctx, session)
    if (await flushIfChallenged(ctx, session, challenge)) {
      await collectOff(ctx.callId)
    }
    return
  }
  await pushPlayed(ctx.callId, next.items, playbackId)
}

/**
 * The silence tick (Twilio's `onSilence`): LiveHub sends it after playback
 * ended and no input came for {@link AUDIOCODES_NO_INPUT_MS}, then again
 * every timeout.
 */
async function onNoUserInput(ctx: Ctx): Promise<void> {
  // Keep in sync with Twilio's `onSilence` (twilio-webhook.ts): the silence /
  // keypad decision exists in both handlers. They differ on purpose (LiveHub
  // ticks are POSTed activities with a 10 s resume and a 60 s menu-only
  // window; Twilio answers with TwiML), but a change here must be mirrored.
  const session = await voiceCallSessionStore.get(ctx.callId)
  if (!session) {
    // LiveHub sends noUserInput only on a live call. With no session the
    // call is a no-inbox fallback (its hangup may have been discarded by a
    // barge-in) or a start whose enqueue failed: neither should stay up.
    await push(ctx.callId, [audiocodesHangup()])
    return
  }
  if (session.hangingUp) {
    // A hang-up push may have failed after markHangingUp. LiveHub only sends
    // this after playback, and a delivered hangup ends the call: no loop.
    await push(ctx.callId, [audiocodesHangup()])
    return
  }

  if (session.playing) {
    // LiveHub pauses this timer while a message plays, but a tick POSTed just
    // before our new frame reached it can arrive after the batch was marked
    // playing. Every play path stamps lastOutgoingAt with playing, so a batch
    // younger than one no-input period is still on the line: ignore the tick.
    if (ctx.now - session.lastOutgoingAt < AUDIOCODES_NO_INPUT_MS) {
      return
    }
    // Older: the frame we think is playing was lost (no playFinished will
    // come), so resume the queue without the playback guard.
    const playbackId = createId()
    const next = await voiceCallSessionStore.takeNext(ctx.callId, ctx.now, {
      playbackId,
    })
    if (next && !next.hangingUp && !next.done && !next.stale) {
      await pushPlayed(ctx.callId, next.items, playbackId)
    }
    return
  }

  const challenge = await hasPendingChallenge(ctx, session)
  if (await flushIfChallenged(ctx, session, challenge)) {
    await collectOff(ctx.callId)
    return
  }

  if (challenge) {
    await repromptOrHangUp(ctx, session)
    return
  }

  if (hasMenu(session)) {
    // The window starts with the no-input period this first tick ends,
    // never before the last outgoing message: 60 s of listening in total.
    let since = session.pendingSince
    if (since === null || since < session.lastOutgoingAt) {
      since = Math.max(session.lastOutgoingAt, ctx.now - AUDIOCODES_NO_INPUT_MS)
      await voiceCallSessionStore.setPending(ctx.callId, since)
    }
    if (ctx.now - since >= PENDING_HANGUP_MS) {
      await hangUp(ctx, session)
    }
    return
  }

  if (session.pendingSince !== null) {
    await voiceCallSessionStore.setPending(ctx.callId, null)
  }
  const lastActivity = Math.max(session.lastOutgoingAt, session.startedAt)
  if (session.queue.length === 0 && ctx.now - lastActivity >= IDLE_HANGUP_MS) {
    await hangUp(ctx, session)
  }
}

/**
 * Silence on a pending question: its prompt (as last spoken) is spoken again
 * with barge-in, at most {@link MAX_REPROMPTS} times; the next silence hangs
 * up. A partial key buffer is dropped, never submitted.
 */
async function repromptOrHangUp(ctx: Ctx, session: Session): Promise<void> {
  const playbackId = createId()
  const r = await voiceCallSessionStore.reprompt(
    ctx.callId,
    MAX_REPROMPTS,
    ctx.now,
    { playbackId },
  )
  switch (r.outcome) {
    case "speak":
      await push(ctx.callId, [
        audiocodesMessage(playbackId, r.texts.join(" "), true),
      ])
      return
    case "exhausted":
      await hangUp(ctx, session)
      return
    default:
      return
  }
}

/**
 * LiveHub reports the call ended (`disconnect`): an answer still held is
 * submitted, the session ends and the link is closed. A pending question is
 * not settled here; the contact's next call settles it.
 */
export async function endAudioCodesCall(p: {
  conversationId: string
  queue: ContextQueue
}): Promise<void> {
  const callId = p.conversationId
  try {
    const session = await voiceCallSessionStore.get(callId)
    if (session) {
      await flushHeldAnswer(p.queue, callId, session.inboxId)
    }
  } finally {
    // Always end the session and close the link, even when the held-answer
    // enqueue throws (the error still propagates).
    try {
      await voiceCallSessionStore.end(callId)
    } finally {
      await voiceAudioCodesLink.closeConversation(callId)
    }
  }
}
