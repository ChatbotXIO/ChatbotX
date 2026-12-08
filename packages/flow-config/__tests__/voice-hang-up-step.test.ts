import { describe, expect, test } from "vitest"
import { stepExecutionKinds } from "../src/channel-rules/policies/define"
import {
  voiceHangUpStepDefaultFn,
  voiceHangUpStepSchema,
} from "../src/steps/voice-hang-up"

describe("voiceHangUp step", () => {
  test("parses a minimal step", () => {
    const parsed = voiceHangUpStepSchema.parse({
      id: "1",
      stepType: "voiceHangUp",
    })
    expect(parsed.stepType).toBe("voiceHangUp")
  })

  test("default fn builds a valid step", () => {
    expect(
      voiceHangUpStepSchema.safeParse(voiceHangUpStepDefaultFn()).success,
    ).toBe(true)
  })

  test("runs in the worker", () => {
    expect(stepExecutionKinds.voiceHangUp).toBe("worker")
  })
})
