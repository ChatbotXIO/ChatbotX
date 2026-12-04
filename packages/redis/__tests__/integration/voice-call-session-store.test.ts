// @vitest-environment node

import { randomUUID } from "node:crypto"
import Redis from "ioredis"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  type VoiceQueueItem,
  voiceCallSessionStoreFactory,
} from "../../src/voice-call-session-store"
import { realRedisUrl } from "./redis-url"

const redisUrl = realRedisUrl()
const say = (
  text: string,
  digitMap: Record<string, string> = {},
): VoiceQueueItem => ({
  kind: "say",
  text,
  digitMap,
})

describe.skipIf(!redisUrl)("voice call session store against Redis", () => {
  let client: Redis
  let store: ReturnType<typeof voiceCallSessionStoreFactory>
  const run = randomUUID()
  const inbox = `in-${run}`
  let n = 0
  const fresh = () => {
    n += 1
    return {
      provider: "twilio" as const,
      callId: `CA-${run}-${n}`,
      workspaceId: "w1",
      inboxId: inbox,
      contactSourceId: `+1555${run}-${n}`,
    }
  }
  const created: string[] = []
  const make = async (base = fresh()) => {
    created.push(base.callId)
    await store.create(base)
    return base
  }

  beforeAll(() => {
    if (!redisUrl) {
      throw new Error("REDIS_URL is required for Redis integration tests")
    }
    client = new Redis(redisUrl)
    store = voiceCallSessionStoreFactory(async () => client)
  })

  afterAll(async () => {
    for (const id of created) {
      await store.end(id)
    }
    await client.quit()
  })

  test("create stores a fresh idle session with TTL; duplicate returns exists", async () => {
    const base = fresh()
    created.push(base.callId)
    expect(await store.create(base)).toBe("created")
    expect(await store.create(base)).toBe("exists")
    const s = await store.get(base.callId)
    expect(s).toMatchObject({
      ...base,
      playing: false,
      queue: [],
      digitMap: {},
      conversationId: null,
      pendingSince: null,
      hangingUp: false,
      keyBuffer: "",
      expectingAnswer: false,
      heldAnswer: null,
      held: [],
      heldSince: null,
      prompt: null,
      reprompts: 0,
    })
    const ttl = await client.ttl(`voice:call:${base.callId}`)
    expect(ttl).toBeGreaterThan(3500)
  })

  test("concurrent deliver on idle call yields exactly one play", async () => {
    const base = await make()
    const r = await Promise.all([
      store.deliver(base.callId, say("a"), null),
      store.deliver(base.callId, say("b"), null),
    ])
    expect(r.sort()).toEqual(["play", "queued"])
  })

  test("many concurrent delivers yield exactly one play and keep all queued", async () => {
    const base = await make()
    const r = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.deliver(base.callId, say(`m${i}`), null),
      ),
    )
    expect(r.filter((x) => x === "play")).toHaveLength(1)
    expect(r.filter((x) => x === "queued")).toHaveLength(19)
    expect((await store.get(base.callId))?.queue).toHaveLength(19)
  })

  test("deliver on missing call returns missing; stores conversationId", async () => {
    expect(await store.deliver("CA-none", say("a"), null)).toBe("missing")
    const base = await make()
    await store.deliver(base.callId, say("a", { "1": "x" }), "conv1")
    const s = await store.get(base.callId)
    expect(s?.conversationId).toBe("conv1")
    expect(s?.digitMap).toEqual({ "1": "x" })
    expect(s?.playing).toBe(true)
    expect(s?.lastOutgoingAt).toBeGreaterThan(0)
  })

  test("takeNext drains queue, then reports done and goes idle", async () => {
    const base = await make()
    await store.deliver(base.callId, say("a"), null)
    await store.deliver(base.callId, say("b", { "1": "y" }), null)
    await store.deliver(base.callId, say("c", { "2": "z" }), null)
    expect(await store.takeNext(base.callId)).toEqual({
      items: [say("b", { "1": "y" }), say("c", { "2": "z" })],
      done: false,
      hangingUp: false,
    })
    expect((await store.get(base.callId))?.digitMap).toEqual({ "2": "z" })
    expect(await store.takeNext(base.callId)).toEqual({
      items: [],
      done: true,
      hangingUp: false,
    })
    const s = await store.get(base.callId)
    expect(s?.playing).toBe(false)
    expect(s?.queue).toEqual([])
    expect(await store.takeNext("CA-none")).toBeNull()
  })

  test("takeNext stops after hangup marker", async () => {
    const base = await make()
    await store.deliver(base.callId, say("a"), null)
    await store.deliver(base.callId, say("b"), null)
    await store.deliver(base.callId, { kind: "hangup" }, null)
    await store.deliver(base.callId, say("c"), null)
    expect(await store.takeNext(base.callId)).toEqual({
      items: [say("b"), { kind: "hangup" }],
      done: false,
      hangingUp: false,
    })
    expect((await store.get(base.callId))?.queue).toEqual([say("c")])
  })

  test("attachConversation binds the conversation and refreshes both TTLs", async () => {
    const base = await make()
    const idx = `voice:active:${base.inboxId}:${base.contactSourceId}`
    const ck = `voice:call:${base.callId}`
    await store.deliver(base.callId, say("a", { "1": "x" }), null)
    await client.pexpire(idx, 1000)
    await client.pexpire(ck, 1000)

    expect(await store.attachConversation(base.callId, "conv-9")).toBe(true)

    const s = await store.get(base.callId)
    expect(s?.conversationId).toBe("conv-9")
    // Only the conversation changes; playback state is untouched.
    expect(s?.playing).toBe(true)
    expect(s?.digitMap).toEqual({ "1": "x" })
    expect(await client.ttl(idx)).toBeGreaterThan(3500)
    expect(await client.ttl(ck)).toBeGreaterThan(3500)
    // A later null-conversation deliver keeps the attached conversation.
    await store.deliver(base.callId, say("b"), null)
    expect((await store.get(base.callId))?.conversationId).toBe("conv-9")
  })

  test("attachConversation on a gone call is a no-op", async () => {
    expect(await store.attachConversation("CA-none", "conv-1")).toBe(false)
    expect(await store.get("CA-none")).toBeNull()
  })

  test("attachConversation on a stale call leaves a newer call's index TTL alone", async () => {
    const a = fresh()
    const b = { ...a, callId: `${a.callId}-2` }
    await make(a)
    await make(b)
    const idx = `voice:active:${a.inboxId}:${a.contactSourceId}`
    await client.pexpire(idx, 1000)
    await store.attachConversation(a.callId, "conv-a")
    expect(await client.ttl(idx)).toBeLessThanOrEqual(1)
    expect((await store.get(a.callId))?.conversationId).toBe("conv-a")
  })

  test("markInterrupted and setPending update the session", async () => {
    const base = await make()
    await store.markInterrupted(base.callId, 1234)
    await store.setPending(base.callId, 5678)
    let s = await store.get(base.callId)
    expect(s?.lastInterruptAt).toBe(1234)
    expect(s?.pendingSince).toBe(5678)
    await store.setPending(base.callId, null)
    s = await store.get(base.callId)
    expect(s?.pendingSince).toBeNull()
    await store.markInterrupted("CA-none", 1)
    expect(await store.get("CA-none")).toBeNull()
  })

  test("clearInputExpectation drops the menu and the pending window, refreshing TTLs", async () => {
    const base = await make()
    await store.deliver(base.callId, say("pick", { "1": "a", "2": "b" }), null)
    await store.setPending(base.callId, 5678)
    const idx = `voice:active:${base.inboxId}:${base.contactSourceId}`
    await client.pexpire(idx, 1000)
    await client.pexpire(`voice:call:${base.callId}`, 1000)

    await store.clearInputExpectation(base.callId)

    const s = await store.get(base.callId)
    expect(s?.digitMap).toEqual({})
    expect(s?.pendingSince).toBeNull()
    expect(s?.playing).toBe(true)
    expect(await client.ttl(idx)).toBeGreaterThan(3500)
    expect(await client.ttl(`voice:call:${base.callId}`)).toBeGreaterThan(3500)
    await store.clearInputExpectation("CA-none")
    expect(await store.get("CA-none")).toBeNull()
  })

  test("create replaces the active-call index; old callId no longer resolves", async () => {
    const a = fresh()
    const b = { ...a, callId: `${a.callId}-2` }
    await make(a)
    await make(b)
    expect(await store.findActiveCallId(a.inboxId, a.contactSourceId)).toBe(
      b.callId,
    )
    await store.end(a.callId)
    expect(await store.findActiveCallId(a.inboxId, a.contactSourceId)).toBe(
      b.callId,
    )
    expect(await store.get(a.callId)).toBeNull()
    await store.end(b.callId)
    expect(
      await store.findActiveCallId(a.inboxId, a.contactSourceId),
    ).toBeNull()
  })

  test("writes refresh both call and active-index TTLs", async () => {
    const base = await make()
    const idx = `voice:active:${base.inboxId}:${base.contactSourceId}`
    const ck = `voice:call:${base.callId}`
    await client.pexpire(idx, 1000)
    await client.pexpire(ck, 1000)
    await store.deliver(base.callId, say("a"), null)
    expect(await client.ttl(idx)).toBeGreaterThan(3500)
    expect(await client.ttl(ck)).toBeGreaterThan(3500)
    await client.pexpire(idx, 1000)
    await store.takeNext(base.callId)
    expect(await client.ttl(idx)).toBeGreaterThan(3500)
  })

  test("a stale call does not refresh a newer call's index TTL", async () => {
    const a = fresh()
    const b = { ...a, callId: `${a.callId}-2` }
    await make(a)
    await make(b)
    const idx = `voice:active:${a.inboxId}:${a.contactSourceId}`
    await client.pexpire(idx, 1000)
    await store.deliver(a.callId, say("a"), null)
    expect(await client.ttl(idx)).toBeLessThanOrEqual(1)
  })

  test("takeNext stamps lastOutgoingAt with the supplied now", async () => {
    const base = await make()
    await store.deliver(base.callId, say("a"), null)
    await store.deliver(base.callId, say("b"), null)
    await store.takeNext(base.callId, 777)
    expect((await store.get(base.callId))?.lastOutgoingAt).toBe(777)
  })

  test("deliver hangup on idle call plays with empty digitMap", async () => {
    const base = await make()
    expect(await store.deliver(base.callId, { kind: "hangup" }, null)).toBe(
      "play",
    )
    const s = await store.get(base.callId)
    expect(s?.digitMap).toEqual({})
    expect(s?.playing).toBe(true)
  })

  test("takeNext with hangup at queue head returns it and keeps the menu", async () => {
    const base = await make()
    await store.deliver(base.callId, say("a", { "1": "x" }), null)
    await store.deliver(base.callId, { kind: "hangup" }, null)
    expect(await store.takeNext(base.callId)).toMatchObject({
      items: [{ kind: "hangup" }],
      done: false,
    })
    expect((await store.get(base.callId))?.digitMap).toEqual({ "1": "x" })
  })

  test("deliver: a following say with no menu keeps the session menu", async () => {
    const base = await make()
    await store.deliver(
      base.callId,
      say("press 1 to skip", { "1": "Skip" }),
      null,
    )
    // Queued behind the menu, then played by takeNext.
    await store.deliver(base.callId, say("what is your number?"), null)
    expect((await store.get(base.callId))?.digitMap).toEqual({ "1": "Skip" })
    await store.takeNext(base.callId)
    expect((await store.get(base.callId))?.digitMap).toEqual({ "1": "Skip" })
    // Played directly by deliver on an idle call.
    await store.takeNext(base.callId)
    expect(await store.deliver(base.callId, say("again?"), null)).toBe("play")
    expect((await store.get(base.callId))?.digitMap).toEqual({ "1": "Skip" })
  })

  test("a new menu replaces the old one; answering clears it", async () => {
    const base = await make()
    await store.deliver(base.callId, say("a", { "1": "x" }), null)
    await store.deliver(base.callId, say("b"), null)
    await store.deliver(base.callId, say("c", { "2": "y" }), null)
    await store.takeNext(base.callId)
    expect((await store.get(base.callId))?.digitMap).toEqual({ "2": "y" })
    await store.clearInputExpectation(base.callId)
    expect((await store.get(base.callId))?.digitMap).toEqual({})
  })
  test("a popped hangup marks the call hanging up; later takeNext and deliver stop", async () => {
    const base = await make()
    await store.deliver(base.callId, say("a"), null)
    await store.deliver(base.callId, say("bye"), null)
    await store.deliver(base.callId, { kind: "hangup" }, null)
    expect((await store.get(base.callId))?.hangingUp).toBe(false)
    expect(await store.takeNext(base.callId)).toEqual({
      items: [say("bye"), { kind: "hangup" }],
      done: false,
      hangingUp: false,
    })
    expect((await store.get(base.callId))?.hangingUp).toBe(true)
    // A racing webhook after the hangup was handed to Twilio.
    expect(await store.takeNext(base.callId)).toEqual({
      items: [],
      done: false,
      hangingUp: true,
      transferTo: null,
    })
    expect(await store.deliver(base.callId, say("late"), null)).toBe("missing")
  })

  test("takeNext on a call already transferring returns the transfer target", async () => {
    const base = await make()
    await store.deliver(base.callId, say("a"), null)
    await store.deliver(
      base.callId,
      { kind: "hangup", transferTo: "+15550001111" },
      null,
    )
    await store.takeNext(base.callId)
    expect(await store.takeNext(base.callId)).toEqual({
      items: [],
      done: false,
      hangingUp: true,
      transferTo: "+15550001111",
    })
  })

  test("a hangup played by deliver marks the call hanging up", async () => {
    const base = await make()
    expect(await store.deliver(base.callId, { kind: "hangup" }, null)).toBe(
      "play",
    )
    expect((await store.get(base.callId))?.hangingUp).toBe(true)
  })

  test("markHangingUp flags the session and refreshes TTLs; gone call is a no-op", async () => {
    const base = await make()
    const idx = `voice:active:${base.inboxId}:${base.contactSourceId}`
    await client.pexpire(idx, 1000)
    await store.markHangingUp(base.callId)
    expect((await store.get(base.callId))?.hangingUp).toBe(true)
    expect(await client.ttl(idx)).toBeGreaterThan(3500)
    await store.markHangingUp("CA-none")
    expect(await store.get("CA-none")).toBeNull()
  })
  test("key buffer: append accumulates, take returns and empties it atomically", async () => {
    const base = await make()
    const idx = `voice:active:${base.inboxId}:${base.contactSourceId}`
    await client.pexpire(idx, 1000)
    expect(await store.appendKeys(base.callId, "4")).toBe("4")
    expect(await client.ttl(idx)).toBeGreaterThan(3500)
    expect(await store.appendKeys(base.callId, "2")).toBe("42")
    const [a, b] = await Promise.all([
      store.takeKeys(base.callId),
      store.takeKeys(base.callId),
    ])
    expect([a, b].sort()).toEqual(["", "42"])
    expect((await store.get(base.callId))?.keyBuffer).toBe("")
    expect(await store.takeKeys("CA-none")).toBe("")
    expect(await store.appendKeys("CA-none", "1")).toBeNull()
  })

  test("key buffer: cleared by clearInputExpectation; refused once hanging up", async () => {
    const base = await make()
    await store.appendKeys(base.callId, "7")
    await store.clearInputExpectation(base.callId)
    expect((await store.get(base.callId))?.keyBuffer).toBe("")
    await store.markHangingUp(base.callId)
    expect(await store.appendKeys(base.callId, "1")).toBeNull()
    expect((await store.get(base.callId))?.keyBuffer).toBe("")
  })
  test("deliver of a pending/answer part sets expectingAnswer; clearInputExpectation resets it", async () => {
    const base = await make()
    await store.deliver(base.callId, say("plain"), null)
    expect((await store.get(base.callId))?.expectingAnswer).toBe(false)
    // Queued behind playback still counts.
    await store.deliver(
      base.callId,
      { ...say("Enter your number"), pendingAnswer: true },
      null,
    )
    expect((await store.get(base.callId))?.expectingAnswer).toBe(true)
    await store.clearInputExpectation(base.callId)
    expect((await store.get(base.callId))?.expectingAnswer).toBe(false)
    await store.deliver(
      base.callId,
      { ...say("Your number?"), keypadAnswer: true },
      null,
    )
    expect((await store.get(base.callId))?.expectingAnswer).toBe(true)
  })

  test("held answer: held once, taken once, kept by clearInputExpectation", async () => {
    const base = await make()
    expect(await store.holdAnswer(base.callId, '{"a":1}')).toBe(true)
    // A second early answer is not stored over the first.
    expect(await store.holdAnswer(base.callId, '{"a":2}')).toBe(false)
    await store.clearInputExpectation(base.callId)
    expect((await store.get(base.callId))?.heldAnswer).toBe('{"a":1}')
    const [x, y] = await Promise.all([
      store.takeHeldAnswer(base.callId),
      store.takeHeldAnswer(base.callId),
    ])
    expect([x, y].filter((v) => v !== null)).toEqual(['{"a":1}'])
    expect((await store.get(base.callId))?.heldAnswer).toBeNull()
    expect(await store.holdAnswer("CA-none", "{}")).toBe(false)
    expect(await store.takeHeldAnswer("CA-none")).toBeNull()
  })
  const instruction = (): VoiceQueueItem => ({
    ...say("Enter your number then press hash.", { "1": "SKIP" }),
    pendingAnswer: true,
    held: true,
    promptPart: true,
  })
  const question = (): VoiceQueueItem => ({
    ...say("What is your number?"),
    keypadAnswer: true,
    promptPart: true,
  })

  test("held instruction + question on an idle call: played together once, prompt recorded", async () => {
    const base = await make()
    const held = await store.deliverItem(base.callId, instruction(), null, 1000)
    expect(held).toEqual({ outcome: "held", heldSince: 1000 })
    let s = await store.get(base.callId)
    expect(s?.playing).toBe(false)
    expect(s?.queue).toEqual([])
    expect(s?.held).toEqual([instruction()])
    expect(s?.expectingAnswer).toBe(true)

    const played = await store.deliverItem(base.callId, question(), null, 1500)
    expect(played).toEqual({
      outcome: "play",
      played: [instruction(), question()],
    })
    s = await store.get(base.callId)
    expect(s?.held).toEqual([])
    expect(s?.heldSince).toBeNull()
    expect(s?.playing).toBe(true)
    expect(s?.digitMap).toEqual({ "1": "SKIP" })
    expect(s?.prompt).toEqual([
      "Enter your number then press hash.",
      "What is your number?",
    ])
    expect(s?.reprompts).toBe(0)
  })

  test("held instruction + question while playing: queued together, popped as one batch", async () => {
    const base = await make()
    await store.deliver(base.callId, say("menu"), null)
    await store.deliverItem(base.callId, instruction(), null)
    expect((await store.get(base.callId))?.queue).toEqual([])
    expect(await store.deliverItem(base.callId, question(), null)).toEqual({
      outcome: "queued",
    })
    const next = await store.takeNext(base.callId)
    expect(next?.items).toEqual([instruction(), question()])
    expect((await store.get(base.callId))?.prompt).toHaveLength(2)
  })

  test("takeNext takes held items only once the hold cap passed, or when forced", async () => {
    const base = await make()
    await store.deliver(base.callId, say("menu"), null)
    await store.deliverItem(base.callId, instruction(), null, 1000)
    expect(await store.takeNext(base.callId, 2500)).toEqual({
      items: [],
      done: true,
      hangingUp: false,
    })
    expect((await store.get(base.callId))?.held).toHaveLength(1)
    expect((await store.takeNext(base.callId, 3000))?.items).toEqual([
      instruction(),
    ])
    expect((await store.get(base.callId))?.held).toEqual([])

    await store.deliverItem(base.callId, instruction(), null, 5000)
    expect(
      (await store.takeNext(base.callId, 5001, { forceHeld: true }))?.items,
    ).toEqual([instruction()])
  })

  test("flushHeld plays the hold once; a stale or taken hold is a no-op", async () => {
    const base = await make()
    await store.deliverItem(base.callId, instruction(), null, 1000)
    expect(await store.flushHeld(base.callId, 999, 3000)).toEqual({
      outcome: "none",
    })
    expect(await store.flushHeld(base.callId, 1000, 3000)).toEqual({
      outcome: "play",
      played: [instruction()],
    })
    expect(await store.flushHeld(base.callId, 1000, 3000)).toEqual({
      outcome: "none",
    })
    // Playing by then: the held items queue behind playback.
    await store.deliverItem(base.callId, instruction(), null, 4000)
    expect(await store.flushHeld(base.callId, 4000, 6000)).toEqual({
      outcome: "queued",
    })
    expect((await store.get(base.callId))?.queue).toEqual([instruction()])
  })

  test("a hang up delivered while text is held takes the held text with it", async () => {
    const base = await make()
    await store.deliverItem(base.callId, instruction(), null)
    expect(
      await store.deliverItem(base.callId, { kind: "hangup" }, null),
    ).toEqual({ outcome: "play", played: [instruction(), { kind: "hangup" }] })
    expect((await store.get(base.callId))?.hangingUp).toBe(true)
  })

  test("requeueFront puts items back in front, marked as already noted", async () => {
    const base = await make()
    await store.deliver(base.callId, say("a"), null)
    await store.deliver(base.callId, say("z"), null)
    await store.requeueFront(base.callId, [question()])
    expect((await store.get(base.callId))?.queue).toEqual([
      { ...question(), noted: true },
      say("z"),
    ])
  })

  test("requeueFront of a batch ending in a hangup clears hangingUp so a resume speaks it", async () => {
    const base = await make()
    // "a" is playing, so the goodbye and the hangup queue behind it.
    await store.deliverItem(base.callId, say("a"), null)
    await store.deliverItem(base.callId, say("Goodbye"), null)
    await store.deliverItem(base.callId, { kind: "hangup" }, null)
    const batch = await store.takeNext(base.callId)
    expect(batch?.items).toEqual([say("Goodbye"), { kind: "hangup" }])
    expect((await store.get(base.callId))?.hangingUp).toBe(true)

    // The push of that batch failed: it goes back, never reached the line.
    await store.requeueFront(base.callId, batch?.items ?? [])
    expect((await store.get(base.callId))?.hangingUp).toBe(false)

    const resumed = await store.takeNext(base.callId)
    expect(resumed?.items).toEqual([
      { ...say("Goodbye"), noted: true },
      { kind: "hangup", noted: true },
    ])
    expect((await store.get(base.callId))?.hangingUp).toBe(true)
  })

  test("requeueFront without a hangup leaves hangingUp as it was", async () => {
    const base = await make()
    await store.deliverItem(base.callId, say("a"), null)
    await store.markHangingUp(base.callId)
    await store.requeueFront(base.callId, [say("b")])
    expect((await store.get(base.callId))?.hangingUp).toBe(true)
  })

  test("reprompt: speaks the recorded prompt twice, drops the key buffer, then is exhausted", async () => {
    const base = await make()
    expect(await store.reprompt(base.callId, 2, 1)).toEqual({
      outcome: "listen",
    })
    await store.clearInputExpectation(base.callId)
    await store.deliverItem(base.callId, instruction(), null)
    await store.deliverItem(base.callId, question(), null)
    await store.takeNext(base.callId)
    await store.appendKeys(base.callId, "4")
    const texts = ["Enter your number then press hash.", "What is your number?"]
    expect(await store.reprompt(base.callId, 2, 10)).toEqual({
      outcome: "speak",
      texts,
    })
    const s = await store.get(base.callId)
    expect(s?.keyBuffer).toBe("")
    expect(s?.playing).toBe(true)
    expect(s?.lastOutgoingAt).toBe(10)
    expect(await store.reprompt(base.callId, 2, 20)).toEqual({
      outcome: "speak",
      texts,
    })
    expect(await store.reprompt(base.callId, 2, 30)).toEqual({
      outcome: "exhausted",
    })
    // An answer starts over and drops this question's words: with no newer
    // prompt recorded, a later silence only listens.
    await store.clearInputExpectation(base.callId)
    expect((await store.get(base.callId))?.prompt).toBeNull()
    expect((await store.reprompt(base.callId, 2, 40)).outcome).toBe("listen")
    expect(await store.reprompt("CA-none", 2, 1)).toEqual({ outcome: "none" })
  })

  test("reprompt on a call that is hanging up does nothing", async () => {
    const base = await make()
    await store.deliverItem(base.callId, instruction(), null)
    await store.deliverItem(base.callId, question(), null)
    await store.markHangingUp(base.callId)
    expect(await store.reprompt(base.callId, 2, 10)).toEqual({
      outcome: "none",
    })
    expect((await store.get(base.callId))?.reprompts).toBe(0)
  })

  test("deliverItem stamps the playbackId on play and leaves it on queued", async () => {
    const base = await make()
    const first = await store.deliverItem(base.callId, say("a"), null, 1, {
      playbackId: "pb1",
    })
    expect(first.outcome).toBe("play")
    expect((await store.get(base.callId))?.playbackId).toBe("pb1")
    const second = await store.deliverItem(base.callId, say("b"), null, 2, {
      playbackId: "pb2",
    })
    expect(second.outcome).toBe("queued")
    const s = await store.get(base.callId)
    expect(s?.playbackId).toBe("pb1")
    expect(s?.queue).toEqual([say("b")])
  })

  test("takeNext with the current finishedPlaybackId pops the next batch and stamps the new playbackId", async () => {
    const base = await make()
    await store.deliverItem(base.callId, say("a"), null, 1, {
      playbackId: "pb1",
    })
    await store.deliver(base.callId, say("b"), null)
    const r = await store.takeNext(base.callId, 5, {
      finishedPlaybackId: "pb1",
      playbackId: "pb2",
    })
    expect(r).toEqual({ items: [say("b")], done: false, hangingUp: false })
    expect((await store.get(base.callId))?.playbackId).toBe("pb2")
  })

  test("takeNext with a stale finishedPlaybackId changes nothing", async () => {
    const base = await make()
    await store.deliverItem(base.callId, say("a"), null, 1, {
      playbackId: "pb1",
    })
    await store.deliver(base.callId, say("b"), null)
    const before = await store.get(base.callId)
    const r = await store.takeNext(base.callId, 5, {
      finishedPlaybackId: "old",
      playbackId: "pb2",
    })
    expect(r).toEqual({ items: [], done: false, hangingUp: false, stale: true })
    const after = await store.get(base.callId)
    expect(after?.queue).toHaveLength(1)
    expect(after?.playbackId).toBe("pb1")
    expect(after).toEqual(before)
  })

  test("takeNext done clears playbackId", async () => {
    const base = await make()
    await store.deliverItem(base.callId, say("a"), null, 1, {
      playbackId: "pb1",
    })
    const r = await store.takeNext(base.callId, 5, {
      finishedPlaybackId: "pb1",
    })
    expect(r?.done).toBe(true)
    const s = await store.get(base.callId)
    expect(s?.playbackId).toBeNull()
    expect(s?.playing).toBe(false)
  })

  test("reprompt speak stamps playbackId", async () => {
    const base = await make()
    await store.deliverItem(base.callId, instruction(), null)
    await store.deliverItem(base.callId, question(), null)
    expect(
      (await store.reprompt(base.callId, 2, 10, { playbackId: "pbR" })).outcome,
    ).toBe("speak")
    expect((await store.get(base.callId))?.playbackId).toBe("pbR")
  })

  test("setDtmfCollect returns true only on change and false when hanging up or gone", async () => {
    const base = await make()
    expect((await store.get(base.callId))?.dtmfCollect).toBe(false)
    expect(await store.setDtmfCollect(base.callId, false)).toBe(false)
    expect(await store.setDtmfCollect(base.callId, true)).toBe(true)
    expect(await store.setDtmfCollect(base.callId, true)).toBe(false)
    expect((await store.get(base.callId))?.dtmfCollect).toBe(true)
    expect(await store.setDtmfCollect(base.callId, false)).toBe(true)
    await store.markHangingUp(base.callId)
    expect(await store.setDtmfCollect(base.callId, true)).toBe(false)
    expect(await store.setDtmfCollect("CA-none", true)).toBe(false)
  })

  test("a session written before the change reads playbackId null and dtmfCollect false", async () => {
    const base = await make()
    const raw = JSON.parse(
      (await client.get(`voice:call:${base.callId}`)) ?? "",
    )
    raw.playbackId = undefined
    raw.dtmfCollect = undefined
    await client.set(`voice:call:${base.callId}`, JSON.stringify(raw), "EX", 60)
    const s = await store.get(base.callId)
    expect(s?.playbackId).toBeNull()
    expect(s?.dtmfCollect).toBe(false)
  })
})
