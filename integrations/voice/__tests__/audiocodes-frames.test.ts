import { describe, expect, it } from "vitest"
import { speakActivities } from "../src/audiocodes/frames"

const say = (text: string, extra: Record<string, unknown> = {}) =>
  ({ kind: "say", text, digitMap: {}, ...extra }) as never

describe("speakActivities", () => {
  it("joins texts into one message with the playbackId", () => {
    expect(
      speakActivities([say("Hello."), say("How are you?")], "pb-1"),
    ).toEqual([{ type: "message", id: "pb-1", text: "Hello. How are you?" }])
  })

  it("adds activityParams.bargeIn only for a pending or keypad answer batch", () => {
    const [plain] = speakActivities([say("Hi")], "pb")
    expect(plain).not.toHaveProperty("activityParams")
    const [pending] = speakActivities(
      [say("Hi", { pendingAnswer: true })],
      "pb",
    )
    expect(pending).toMatchObject({ activityParams: { bargeIn: true } })
    const [keypad] = speakActivities([say("Hi", { keypadAnswer: true })], "pb")
    expect(keypad).toMatchObject({ activityParams: { bargeIn: true } })
    const [lastPlain] = speakActivities(
      [say("a", { pendingAnswer: true }), say("b")],
      "pb",
    )
    expect(lastPlain).not.toHaveProperty("activityParams")
  })

  it("appends hangup after the message", () => {
    expect(
      speakActivities([say("Bye"), { kind: "hangup" } as never], "pb"),
    ).toEqual([
      { type: "message", id: "pb", text: "Bye" },
      { type: "event", name: "hangup" },
    ])
  })

  it("ends with a transfer event when the hangup carries a number", () => {
    expect(
      speakActivities(
        [
          say("Connecting you."),
          { kind: "hangup", transferTo: "+14155552671" } as never,
        ],
        "pb",
      ),
    ).toEqual([
      { type: "message", id: "pb", text: "Connecting you." },
      {
        type: "event",
        name: "transfer",
        activityParams: { transferTarget: "tel:+14155552671" },
      },
    ])
  })

  it("hangup-only batch", () => {
    expect(speakActivities([{ kind: "hangup" } as never], "pb")).toEqual([
      { type: "event", name: "hangup" },
    ])
    expect(speakActivities([], "pb")).toEqual([])
  })
})
