import { describe, expect, it } from "vitest"
import {
  zaloPersonalFindUserStepDefaultFn,
  zaloPersonalFindUserStepSchema,
} from "../src/steps/zalo-personal"

const savedBeforeSendMessage = () => {
  const {
    sendMessage: _sendMessage,
    message: _message,
    ...step
  } = {
    ...zaloPersonalFindUserStepDefaultFn(),
    phoneNumber: "{{phone_number}}",
  }
  return step
}

describe("zaloPersonalFindUserStepSchema", () => {
  it("reads a step saved before sendMessage existed as not sending", () => {
    const parsed = zaloPersonalFindUserStepSchema.parse(
      savedBeforeSendMessage(),
    )
    expect(parsed.sendMessage).toBe(false)
    expect(parsed.message).toBe("")
  })

  it("needs a message when sendMessage is on", () => {
    const result = zaloPersonalFindUserStepSchema.safeParse({
      ...savedBeforeSendMessage(),
      sendMessage: true,
      message: "  ",
    })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.path).toEqual(["message"])
  })

  it("accepts a message with variables", () => {
    const parsed = zaloPersonalFindUserStepSchema.parse({
      ...savedBeforeSendMessage(),
      sendMessage: true,
      message: "Chào {{first_name}}",
    })
    expect(parsed.message).toBe("Chào {{first_name}}")
  })
})
