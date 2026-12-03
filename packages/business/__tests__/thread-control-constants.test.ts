import { describe, expect, test } from "vitest"
import {
  resolveThreadControlActivityText,
  THREAD_CONTROL_ACTIVITY_TEXT,
} from "../src/thread-control/constants"

describe("resolveThreadControlActivityText", () => {
  test("names the escalation partner when WhatsApp passed to it (the default target)", () => {
    expect(resolveThreadControlActivityText("passed", "escalation")).toBe(
      "Conversation passed to the escalation partner",
    )
  })

  test("names the actual WhatsApp target of a pass", () => {
    expect(resolveThreadControlActivityText("passed", "ai_agent")).toBe(
      "Conversation passed to Meta AI",
    )
    expect(resolveThreadControlActivityText("passed", "marketing")).toBe(
      "Conversation passed to Marketing",
    )
  })

  test("stays neutral when the pass target is unknown", () => {
    expect(resolveThreadControlActivityText("passed")).toBe(
      THREAD_CONTROL_ACTIVITY_TEXT.passed,
    )
  })

  test("names the target on every channel alike (a Messenger pass to Meta AI)", () => {
    expect(resolveThreadControlActivityText("passed", "ai_agent")).toBe(
      "Conversation passed to Meta AI",
    )
  })

  test("falls back to the shared text for events a channel does not reword", () => {
    expect(resolveThreadControlActivityText("released")).toBe(
      THREAD_CONTROL_ACTIVITY_TEXT.released,
    )
  })
})
