import {
  sceneDurationSeconds,
  voiceTempo,
} from "@chatbotx.io/utils/post-video-timing"
import { describe, expect, test } from "vitest"

describe("sceneDurationSeconds", () => {
  test("a short sentence without voice stays on screen for 2.5 seconds", () => {
    expect(
      sceneDurationSeconds({ text: "a".repeat(30), voiceSeconds: null }),
    ).toBe(2.5)
  })

  test("a 120-character sentence without voice is capped at 6 seconds", () => {
    expect(
      sceneDurationSeconds({ text: "a".repeat(120), voiceSeconds: null }),
    ).toBe(6)
  })

  test("a 3.1-second voice-over gives 3.5 seconds", () => {
    expect(sceneDurationSeconds({ text: "x", voiceSeconds: 3.1 })).toBeCloseTo(
      3.5,
    )
  })

  test("a long voice-over is not cut off at the silent limit", () => {
    expect(sceneDurationSeconds({ text: "x", voiceSeconds: 8 })).toBeCloseTo(
      8.4,
    )
  })
})

describe("voiceTempo", () => {
  test("a voice that fits the longest scene is played as spoken", () => {
    expect(voiceTempo(9.6)).toBe(1)
    expect(voiceTempo(4)).toBe(1)
  })

  test("a 12-second voice is sped up just enough to end before the 10-second scene's tail, never cut", () => {
    const tempo = voiceTempo(12)

    expect(tempo).toBeCloseTo(1.25)
    expect(
      sceneDurationSeconds({ text: "x", voiceSeconds: 12 / tempo }),
    ).toBeCloseTo(10)
  })
})
