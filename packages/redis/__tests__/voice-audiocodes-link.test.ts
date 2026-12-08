import { describe, expect, test } from "vitest"
import {
  AUDIOCODES_CONFIG_ACK,
  audiocodesConfig,
  audiocodesFrame,
  audiocodesHangup,
  audiocodesMessage,
} from "../src/voice-audiocodes-link"

describe("audiocodes frames", () => {
  test("audiocodesFrame keeps given ids, adds timestamps, wraps in activities", () => {
    const now = Date.UTC(2026, 0, 2, 3, 4, 5)
    const frame = JSON.parse(
      audiocodesFrame(
        [audiocodesMessage("pb1", "hello", true), audiocodesHangup()],
        now,
      ),
    )
    expect(frame.activities).toHaveLength(2)
    expect(frame.activities[0]).toEqual({
      id: "pb1",
      timestamp: "2026-01-02T03:04:05.000Z",
      type: "message",
      text: "hello",
      activityParams: { bargeIn: true },
    })
    expect(frame.activities[1].type).toBe("event")
    expect(frame.activities[1].name).toBe("hangup")
    expect(frame.activities[1].timestamp).toBe("2026-01-02T03:04:05.000Z")
    expect(typeof frame.activities[1].id).toBe("string")
    expect(frame.activities[1].id.length).toBeGreaterThan(0)
  })

  test("builders omit bargeIn unless asked and the ack is an empty config", () => {
    expect(audiocodesMessage("a", "t")).toEqual({
      type: "message",
      id: "a",
      text: "t",
    })
    expect(AUDIOCODES_CONFIG_ACK).toEqual(audiocodesConfig({}))
    expect(AUDIOCODES_CONFIG_ACK).toEqual({
      type: "event",
      name: "config",
      sessionParams: {},
    })
  })
})
