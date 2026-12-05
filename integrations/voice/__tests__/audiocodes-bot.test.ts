// @vitest-environment node
/**
 * The AudioCodes LiveHub state machine over a real Redis call session.
 * Needs `REDIS_URL=redis://localhost:6379`; skips itself against the test
 * preset's non-routable sentinel. The outbox is spied, never written.
 */
import { randomUUID } from "node:crypto"
import {
  AUDIOCODES_CONFIG_ACK,
  cacheConnections,
  type VoiceCallSession,
  voiceAudioCodesLink,
  voiceCallSessionStore,
} from "@chatbotx.io/redis"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import {
  type AudioCodesActivityIn,
  endAudioCodesCall,
  handleAudioCodesActivities,
} from "../src/handlers/audiocodes-bot"

const realRedisUrl = (): string | null => {
  const url = process.env.REDIS_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}
const redisUrl = realRedisUrl()

const NOW = 1_000_000
const CALLER = "+15551234567"
const FALLBACK = "Sorry, this number is not available right now."
const HANGUP = { type: "event", name: "hangup" }
const COLLECT_OFF = {
  type: "event",
  name: "config",
  sessionParams: { dtmfCollect: false },
}

const run = randomUUID()
const INBOX = `inbox-${run}`
let n = 0
const created: string[] = []
const newCall = () => {
  n += 1
  const callId = `ac-${run}-${n}`
  created.push(callId)
  return callId
}

const makeQueue = () => ({
  add: vi.fn<(name: string, payload: unknown) => Promise<unknown>>(
    async () => undefined,
  ),
})

let push: ReturnType<typeof vi.fn>
let close: ReturnType<typeof vi.fn>

const pushed = () => push.mock.calls.map((call) => call[1])

const seed = async (callId: string, patch: Partial<VoiceCallSession> = {}) => {
  await voiceCallSessionStore.create({
    provider: "audiocodes",
    callId,
    workspaceId: "ws-1",
    inboxId: INBOX,
    contactSourceId: CALLER,
  })
  const client = await cacheConnections.useExisting()
  const key = `voice:call:${callId}`
  const raw = await client.get(key)
  const session = JSON.parse(raw ?? "{}") as VoiceCallSession
  await client.set(
    key,
    JSON.stringify({
      ...session,
      conversationId: "conv-1",
      startedAt: 0,
      lastOutgoingAt: NOW,
      ...patch,
    }),
    "EX",
    3600,
  )
}

const handle = (
  callId: string,
  activities: AudioCodesActivityIn[],
  opts: {
    now?: number
    queue?: ReturnType<typeof makeQueue>
    challenge?: boolean
    inbox?: string | null
    frozen?: boolean
  } = {},
) =>
  handleAudioCodesActivities({
    workspaceId: "ws-1",
    conversationId: callId,
    activities,
    queue: opts.queue ?? makeQueue(),
    now: opts.now ?? NOW,
    loadPendingChallenge: async () => opts.challenge ?? false,
    resolveInbox: async () => (opts.inbox === undefined ? INBOX : opts.inbox),
    frozen: opts.frozen ?? false,
  })

const dtmf = (value: string): AudioCodesActivityIn => ({
  type: "event",
  name: "DTMF",
  value,
})
const speech = (text: string, confidence = 0.9): AudioCodesActivityIn => ({
  type: "message",
  text,
  parameters: { confidence },
})
const playFinished = (
  playbackId: string,
  status = "finished",
): AudioCodesActivityIn => ({
  type: "event",
  name: "playFinished",
  value: { playbackId, playedDurationMS: 1000, status },
})
const noUserInput: AudioCodesActivityIn = {
  type: "event",
  name: "noUserInput",
  value: 1,
}
const start = (callee: string | null = "15550001111") => ({
  type: "event",
  name: "start",
  parameters: { caller: CALLER, callee },
})

const say = (text: string, extra: Record<string, unknown> = {}) => ({
  kind: "say" as const,
  text,
  digitMap: {},
  ...extra,
})

const digitsJob = (digits: string, quickReplyPostback: string | null) =>
  expect.objectContaining({
    type: "incomingMessage",
    data: expect.objectContaining({
      integrationType: "voice",
      integrationIdentifier: INBOX,
      payload: expect.objectContaining({
        kind: "digits",
        provider: "audiocodes",
        from: CALLER,
        digits,
        quickReplyPostback,
      }),
    }),
  })

/** The id of the message activity in the `index`-th push. */
const messageIdOf = (index: number): string => {
  const frame = pushed()[index] as Array<{ type: string; id?: string }>
  const message = frame.find((a) => a.type === "message")
  if (!message?.id) {
    throw new Error(`push ${index} has no message`)
  }
  return message.id
}

describe.skipIf(!redisUrl)("handleAudioCodesActivities", () => {
  beforeEach(() => {
    push = vi
      .spyOn(voiceAudioCodesLink, "push")
      .mockResolvedValue(undefined) as unknown as ReturnType<typeof vi.fn>
    close = vi
      .spyOn(voiceAudioCodesLink, "closeConversation")
      .mockResolvedValue(undefined) as unknown as ReturnType<typeof vi.fn>
  })

  afterAll(async () => {
    for (const id of created) {
      await voiceCallSessionStore.end(id)
    }
    await cacheConnections.destroy()
  })

  describe("start", () => {
    it("start creates the session and enqueues voiceCallStarted once", async () => {
      const callId = newCall()
      const queue = makeQueue()

      await handle(callId, [start()], { queue })
      await handle(callId, [start()], { queue })

      expect(queue.add).toHaveBeenCalledTimes(1)
      expect(queue.add).toHaveBeenCalledWith("voiceCallStarted", {
        type: "voiceCallStarted",
        data: {
          integrationType: "voice",
          integrationIdentifier: INBOX,
          payload: {
            kind: "callStarted",
            provider: "audiocodes",
            callId,
            from: CALLER,
            to: "15550001111",
            at: NOW,
          },
        },
      })
      const session = await voiceCallSessionStore.get(callId)
      expect(session).toMatchObject({
        provider: "audiocodes",
        inboxId: INBOX,
        contactSourceId: CALLER,
      })
      expect(push).not.toHaveBeenCalled()
    })

    it("start with no inbox speaks the fallback line then hangs up", async () => {
      const callId = newCall()
      const queue = makeQueue()

      await handle(callId, [start("LiveHub")], { queue, inbox: null })

      expect(pushed()).toEqual([
        [{ type: "message", id: expect.any(String), text: FALLBACK }, HANGUP],
      ])
      expect(queue.add).not.toHaveBeenCalled()
      expect(await voiceCallSessionStore.get(callId)).toBeNull()
    })

    it("start enqueue failure ends the session and rethrows", async () => {
      const callId = newCall()
      const queue = makeQueue()
      queue.add.mockRejectedValueOnce(new Error("queue down"))

      await expect(handle(callId, [start()], { queue })).rejects.toThrow(
        "queue down",
      )

      expect(await voiceCallSessionStore.get(callId)).toBeNull()
      expect(push).not.toHaveBeenCalled()
    })
  })

  describe("DTMF", () => {
    it("menu digit selects its quick reply", async () => {
      const callId = newCall()
      await seed(callId, { digitMap: { "1": "PB_ONE" } })
      const queue = makeQueue()

      await handle(callId, [dtmf("1")], { queue })

      expect(queue.add).toHaveBeenCalledTimes(1)
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        digitsJob("1", "PB_ONE"),
      )
      expect((await voiceCallSessionStore.get(callId))?.digitMap).toEqual({})
      expect(push).not.toHaveBeenCalled()
    })

    it("unmapped menu digit is ignored", async () => {
      const callId = newCall()
      await seed(callId, { digitMap: { "1": "PB_ONE" } })
      const queue = makeQueue()

      await handle(callId, [dtmf("2")], { queue })

      expect(queue.add).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
      expect((await voiceCallSessionStore.get(callId))?.digitMap).toEqual({
        "1": "PB_ONE",
      })
    })

    it("keyed answer 73# submits 73", async () => {
      const callId = newCall()
      await seed(callId)
      const queue = makeQueue()

      await handle(callId, [dtmf("73#")], { queue, challenge: true })

      expect(queue.add).toHaveBeenCalledTimes(1)
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        digitsJob("73", null),
      )
      expect(push).not.toHaveBeenCalled()
    })

    it("73 without # buffers; a later 5# submits 735", async () => {
      const callId = newCall()
      await seed(callId)
      const queue = makeQueue()

      await handle(callId, [dtmf("73")], { queue, challenge: true })
      expect(queue.add).not.toHaveBeenCalled()
      expect((await voiceCallSessionStore.get(callId))?.keyBuffer).toBe("73")

      await handle(callId, [dtmf("5#")], {
        queue,
        challenge: true,
        now: NOW + 1,
      })
      expect(queue.add).toHaveBeenCalledTimes(1)
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        digitsJob("735", null),
      )
      expect((await voiceCallSessionStore.get(callId))?.keyBuffer).toBe("")
      expect(push).not.toHaveBeenCalled()
    })

    it("lone mapped digit during a question selects the quick reply", async () => {
      const callId = newCall()
      await seed(callId, { digitMap: { "1": "PB_SKIP" } })
      const queue = makeQueue()

      await handle(callId, [dtmf("1")], { queue, challenge: true })

      expect(queue.add).toHaveBeenCalledTimes(1)
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        digitsJob("1", "PB_SKIP"),
      )
      expect(push).not.toHaveBeenCalled()
    })

    it("1# during a question is the answer 1", async () => {
      const callId = newCall()
      await seed(callId, { digitMap: { "1": "PB_SKIP" } })
      const queue = makeQueue()

      await handle(callId, [dtmf("1#")], { queue, challenge: true })

      expect(queue.add).toHaveBeenCalledTimes(1)
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        digitsJob("1", null),
      )
      expect(push).not.toHaveBeenCalled()
    })

    it("lone # with an empty buffer submits nothing", async () => {
      const callId = newCall()
      await seed(callId)
      const queue = makeQueue()

      await handle(callId, [dtmf("#")], { queue, challenge: true })

      expect(queue.add).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
    })

    it("acks every DTMF value while collecting", async () => {
      const callId = newCall()
      await seed(callId, { dtmfCollect: true, digitMap: { "1": "PB" } })
      const queue = makeQueue()

      // Buffered keys, then an unmapped menu key with no question: each value
      // is answered so LiveHub keeps sending the next ones (POC #12).
      await handle(callId, [dtmf("7")], { queue, challenge: true })
      await handle(callId, [dtmf("3")], { queue, challenge: true })
      await handle(callId, [dtmf("9")], { queue, challenge: false })

      expect(pushed()).toEqual([
        [AUDIOCODES_CONFIG_ACK],
        [AUDIOCODES_CONFIG_ACK],
        [AUDIOCODES_CONFIG_ACK],
      ])
      expect(queue.add).not.toHaveBeenCalled()
      expect((await voiceCallSessionStore.get(callId))?.dtmfCollect).toBe(true)
    })

    it("an accepted answer turns collect off once", async () => {
      const callId = newCall()
      await seed(callId, { dtmfCollect: true })
      const queue = makeQueue()

      await handle(callId, [dtmf("42#")], { queue, challenge: true })
      await handle(callId, [dtmf("9#")], {
        queue,
        challenge: true,
        now: NOW + 1,
      })

      expect(pushed()).toEqual([[AUDIOCODES_CONFIG_ACK], [COLLECT_OFF]])
      expect(queue.add).toHaveBeenCalledTimes(2)
      expect(queue.add).toHaveBeenNthCalledWith(
        1,
        "incomingMessage",
        digitsJob("42", null),
      )
      expect(queue.add).toHaveBeenNthCalledWith(
        2,
        "incomingMessage",
        digitsJob("9", null),
      )
      expect((await voiceCallSessionStore.get(callId))?.dtmfCollect).toBe(false)
    })

    it("early-window answer is held and flushed by the first playFinished that sees the challenge", async () => {
      const callId = newCall()
      await seed(callId, {
        expectingAnswer: true,
        dtmfCollect: true,
        playing: true,
        playbackId: "pb-1",
        queue: [say("What is your code?", { keypadAnswer: true })],
      })
      const queue = makeQueue()

      // Typed during the instruction, before the challenge exists: held.
      await handle(callId, [dtmf("42#")], { queue, challenge: false })
      expect(queue.add).not.toHaveBeenCalled()
      expect(
        (await voiceCallSessionStore.get(callId))?.heldAnswer,
      ).not.toBeNull()

      // The instruction ends; the question goes on the line. Still no
      // challenge: nothing flushed.
      await handle(callId, [playFinished("pb-1")], {
        queue,
        challenge: false,
        now: NOW + 1,
      })
      const questionId = messageIdOf(2)
      expect(queue.add).not.toHaveBeenCalled()

      // The question ends with the challenge written: the held answer goes.
      await handle(callId, [playFinished(questionId)], {
        queue,
        challenge: true,
        now: NOW + 2,
      })

      expect(queue.add).toHaveBeenCalledTimes(1)
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        digitsJob("42", null),
      )
      // The held answer is complete, so collect goes off when it is held.
      expect(pushed()).toEqual([
        [AUDIOCODES_CONFIG_ACK],
        [COLLECT_OFF],
        [
          {
            type: "message",
            id: questionId,
            text: "What is your code?",
            activityParams: { bargeIn: true },
          },
        ],
      ])
      const session = await voiceCallSessionStore.get(callId)
      expect(session?.heldAnswer).toBeNull()
      expect(session?.dtmfCollect).toBe(false)
    })
  })

  describe("speech", () => {
    it("speech answers a pending question", async () => {
      const callId = newCall()
      await seed(callId, { digitMap: { "1": "PB_SKIP" } })
      const queue = makeQueue()

      await handle(callId, [speech("blue", 0.87)], { queue, challenge: true })

      expect(queue.add).toHaveBeenCalledTimes(1)
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        expect.objectContaining({
          data: expect.objectContaining({
            integrationIdentifier: INBOX,
            payload: expect.objectContaining({
              kind: "speech",
              provider: "audiocodes",
              callId,
              from: CALLER,
              text: "blue",
              confidence: 0.87,
            }),
          }),
        }),
      )
      expect((await voiceCallSessionStore.get(callId))?.digitMap).toEqual({})
      expect(push).not.toHaveBeenCalled()
    })
  })

  describe("playFinished", () => {
    it("ignores playFinished for another playback", async () => {
      const callId = newCall()
      await seed(callId, {
        playing: true,
        playbackId: "pb-1",
        queue: [say("next")],
      })

      const queue = makeQueue()

      await handle(callId, [playFinished("pb-old", "ignored")], { queue })

      expect(push).not.toHaveBeenCalled()
      expect(queue.add).not.toHaveBeenCalled()
      const session = await voiceCallSessionStore.get(callId)
      expect(session?.queue).toHaveLength(1)
      expect(session?.playing).toBe(true)
      expect(session?.playbackId).toBe("pb-1")
    })

    it("playFinished for the current playback speaks the next batch with a new playbackId", async () => {
      const callId = newCall()
      await seed(callId, {
        playing: true,
        playbackId: "pb-1",
        queue: [say("next")],
      })

      const queue = makeQueue()

      await handle(callId, [playFinished("pb-1", "aborted")], { queue })

      const id = messageIdOf(0)
      expect(id).not.toBe("pb-1")
      expect(pushed()).toEqual([[{ type: "message", id, text: "next" }]])
      expect(queue.add).not.toHaveBeenCalled()
      const session = await voiceCallSessionStore.get(callId)
      expect(session?.playbackId).toBe(id)
      expect(session?.queue).toHaveLength(0)
    })
  })

  describe("noUserInput", () => {
    it("noUserInput while playing resumes the queue", async () => {
      const callId = newCall()
      await seed(callId, {
        playing: true,
        playbackId: "pb-lost",
        // Started playing 10 s ago: the frame was lost, resume.
        lastOutgoingAt: NOW,
        queue: [say("next")],
      })

      const queue = makeQueue()

      await handle(callId, [noUserInput], { queue, now: NOW + 10_000 })

      const id = messageIdOf(0)
      expect(pushed()).toEqual([[{ type: "message", id, text: "next" }]])
      expect(queue.add).not.toHaveBeenCalled()
      expect((await voiceCallSessionStore.get(callId))?.playbackId).toBe(id)
    })

    it("noUserInput right after a batch started playing is ignored", async () => {
      const callId = newCall()
      // A tick POSTed just before our new frame reached LiveHub: the batch
      // started playing (lastOutgoingAt) less than 10 s ago.
      await seed(callId, {
        playing: true,
        playbackId: "pb-1",
        lastOutgoingAt: NOW,
        queue: [say("next")],
      })
      const queue = makeQueue()

      await handle(callId, [noUserInput], { queue, now: NOW + 9999 })

      expect(push).not.toHaveBeenCalled()
      expect(queue.add).not.toHaveBeenCalled()
      const session = await voiceCallSessionStore.get(callId)
      expect(session?.playing).toBe(true)
      expect(session?.playbackId).toBe("pb-1")
      expect(session?.queue).toHaveLength(1)
    })

    it("noUserInput re-prompts a pending question twice with barge-in, then hangs up", async () => {
      const callId = newCall()
      await seed(callId, { prompt: ["Enter your code.", "Then press #."] })
      const queue = makeQueue()
      const opts = { queue, challenge: true }

      await handle(callId, [noUserInput], { ...opts, now: NOW + 10_000 })
      const first = messageIdOf(0)
      await handle(callId, [playFinished(first)], {
        ...opts,
        now: NOW + 11_000,
      })
      await handle(callId, [noUserInput], { ...opts, now: NOW + 21_000 })
      const second = messageIdOf(1)
      await handle(callId, [playFinished(second)], {
        ...opts,
        now: NOW + 22_000,
      })
      await handle(callId, [noUserInput], { ...opts, now: NOW + 32_000 })

      const prompt = (id: string) => ({
        type: "message",
        id,
        text: "Enter your code. Then press #.",
        activityParams: { bargeIn: true },
      })
      expect(first).not.toBe(second)
      expect(pushed()).toEqual([[prompt(first)], [prompt(second)], [HANGUP]])
      expect(queue.add).not.toHaveBeenCalled()
      expect((await voiceCallSessionStore.get(callId))?.hangingUp).toBe(true)
    })

    it("noUserInput hangs up an idle call after 10 s", async () => {
      const callId = newCall()
      await seed(callId)
      const queue = makeQueue()

      await handle(callId, [noUserInput], { queue, now: NOW + 9999 })
      expect(push).not.toHaveBeenCalled()

      await handle(callId, [noUserInput], { queue, now: NOW + 10_000 })
      expect(pushed()).toEqual([[HANGUP]])
      expect(queue.add).not.toHaveBeenCalled()
      expect((await voiceCallSessionStore.get(callId))?.hangingUp).toBe(true)
    })

    it("noUserInput keeps a menu-only call 60 s, then hangs up", async () => {
      const callId = newCall()
      await seed(callId, { digitMap: { "1": "PB" } })
      const queue = makeQueue()

      await handle(callId, [noUserInput], { queue, now: NOW + 10_000 })
      await handle(callId, [noUserInput], { queue, now: NOW + 59_999 })
      expect(push).not.toHaveBeenCalled()
      expect((await voiceCallSessionStore.get(callId))?.pendingSince).toBe(NOW)

      await handle(callId, [noUserInput], { queue, now: NOW + 60_000 })
      expect(pushed()).toEqual([[HANGUP]])
      expect(queue.add).not.toHaveBeenCalled()
      expect((await voiceCallSessionStore.get(callId))?.hangingUp).toBe(true)
    })

    it("noUserInput on a hanging-up call re-sends the hangup", async () => {
      const callId = newCall()
      await seed(callId, { hangingUp: true })
      const queue = makeQueue()

      await handle(callId, [noUserInput], { queue, now: NOW + 10_000 })

      expect(pushed()).toEqual([[HANGUP]])
      expect(queue.add).not.toHaveBeenCalled()
    })

    it("a played transfer is recorded and re-sent as the transfer", async () => {
      const callId = newCall()
      await seed(callId)
      const queue = makeQueue()

      const result = await voiceCallSessionStore.deliverItem(
        callId,
        { kind: "hangup", transferTo: "+14155552671" },
        null,
        NOW,
      )
      expect(result.outcome).toBe("play")
      const session = await voiceCallSessionStore.get(callId)
      expect(session?.hangingUp).toBe(true)
      expect(session?.transferTo).toBe("+14155552671")

      await handle(callId, [noUserInput], { queue, now: NOW + 10_000 })

      expect(pushed()).toEqual([
        [
          {
            type: "event",
            name: "transfer",
            activityParams: { transferTarget: "tel:+14155552671" },
          },
        ],
      ])
    })

    it("a requeued transfer clears the recorded target", async () => {
      const callId = newCall()
      await seed(callId)
      const item = { kind: "hangup" as const, transferTo: "+14155552671" }

      await voiceCallSessionStore.deliverItem(callId, item, null, NOW)
      await voiceCallSessionStore.requeueFront(callId, [item])

      const session = await voiceCallSessionStore.get(callId)
      expect(session?.hangingUp).toBe(false)
      expect(session?.transferTo).toBeNull()
      expect(session?.queue).toEqual([{ ...item, noted: true }])
    })
  })

  describe("ending", () => {
    it("no input is routed after a hang up", async () => {
      const callId = newCall()
      await seed(callId)
      const queue = makeQueue()

      // Idle 10 s: hung up.
      await handle(callId, [noUserInput], { queue, now: NOW + 60_000 })
      expect(pushed()).toEqual([[HANGUP]])

      await handle(callId, [dtmf("1"), dtmf("42#"), speech("hello")], {
        queue,
        challenge: true,
        now: NOW + 60_001,
      })

      expect(queue.add).not.toHaveBeenCalled()
      expect(pushed()).toEqual([[HANGUP]])
    })

    it("frozen workspace hangs up and ignores input", async () => {
      const callId = newCall()
      await seed(callId, { digitMap: { "1": "PB" }, dtmfCollect: true })
      const queue = makeQueue()

      await handle(callId, [dtmf("1"), speech("hi")], {
        queue,
        challenge: true,
        frozen: true,
      })
      await handle(callId, [dtmf("1"), noUserInput], {
        queue,
        challenge: true,
        frozen: true,
        now: NOW + 10_000,
      })

      // The noUserInput of a frozen, already hanging-up call re-sends the hangup.
      expect(pushed()).toEqual([[HANGUP], [HANGUP]])
      expect(queue.add).not.toHaveBeenCalled()
      expect((await voiceCallSessionStore.get(callId))?.hangingUp).toBe(true)
    })

    it("noUserInput on a frozen workspace with no session hangs up", async () => {
      const callId = newCall()

      await handle(callId, [noUserInput], { frozen: true, now: NOW + 10_000 })

      expect(pushed()).toEqual([[HANGUP]])
    })

    it("noUserInput with no session hangs up (a lost fallback hangup)", async () => {
      const callId = newCall()
      const queue = makeQueue()

      await handle(callId, [noUserInput], { queue, now: NOW + 10_000 })

      expect(pushed()).toEqual([[HANGUP]])
      expect(queue.add).not.toHaveBeenCalled()
    })

    it("disconnect still ends the session and closes the link when the held-answer enqueue throws", async () => {
      const callId = newCall()
      const held = {
        kind: "digits",
        provider: "audiocodes",
        callId,
        from: CALLER,
        at: NOW,
        digits: "42",
        quickReplyPostback: null,
      }
      await seed(callId, { heldAnswer: JSON.stringify(held) })
      const queue = makeQueue()
      queue.add.mockRejectedValueOnce(new Error("redis down"))

      await expect(
        endAudioCodesCall({ conversationId: callId, queue }),
      ).rejects.toThrow("redis down")

      expect(await voiceCallSessionStore.get(callId)).toBeNull()
      expect(close).toHaveBeenCalledWith(callId)
    })

    it("disconnect flushes a held answer, ends the session and closes the link; a partial key buffer is not submitted", async () => {
      const callId = newCall()
      const held = {
        kind: "digits",
        provider: "audiocodes",
        callId,
        from: CALLER,
        at: NOW,
        digits: "42",
        quickReplyPostback: null,
      }
      await seed(callId, { heldAnswer: JSON.stringify(held), keyBuffer: "12" })
      const queue = makeQueue()

      await endAudioCodesCall({ conversationId: callId, queue })

      expect(queue.add).toHaveBeenCalledTimes(1)
      expect(queue.add).toHaveBeenCalledWith("incomingMessage", {
        type: "incomingMessage",
        data: {
          integrationType: "voice",
          integrationIdentifier: INBOX,
          payload: held,
        },
      })
      expect(await voiceCallSessionStore.get(callId)).toBeNull()
      expect(close).toHaveBeenCalledWith(callId)
      expect(push).not.toHaveBeenCalled()
    })
  })
})
