import { describe, expect, test } from "vitest"
import { stepExecutionKinds } from "../src/channel-rules/policies/define"
import {
  voiceTransferCallStepDefaultFn,
  voiceTransferCallStepSchema,
} from "../src/steps/voice-transfer-call"

const parse = (phoneNumber: string) =>
  voiceTransferCallStepSchema.safeParse({
    id: "1",
    stepType: "voiceTransferCall",
    phoneNumber,
  })

describe("voiceTransferCall step", () => {
  test("accepts an E.164 number", () => {
    expect(parse("+14155552671").success).toBe(true)
  })

  test("accepts an expression with a variable", () => {
    expect(parse("{{bot_field:123}}").success).toBe(true)
  })

  test("rejects a national number and an empty value", () => {
    expect(parse("4155552671").success).toBe(false)
    expect(parse("").success).toBe(false)
  })

  test("default fn starts with an empty number", () => {
    const step = voiceTransferCallStepDefaultFn()
    expect(step.stepType).toBe("voiceTransferCall")
    expect(step.phoneNumber).toBe("")
  })

  test("runs in the worker", () => {
    expect(stepExecutionKinds.voiceTransferCall).toBe("worker")
  })
})
