import { CHANNEL_CAPABILITIES } from "@chatbotx.io/utils/channel"
import { describe, expect, test } from "vitest"
import { resolveStepValidator } from "../src/channel-rules/channel-validator"
import {
  CHANNEL_FLOW_POLICIES,
  channelOffersQuickReplies,
  stepSupport,
} from "../src/channel-rules/policies"
import { sendTextValidator } from "../src/channel-rules/send-text-validator"

const parseSendText = (text: string) =>
  resolveStepValidator(sendTextValidator, "sms").safeParse({
    buttons: [],
    id: "1",
    stepType: "sendText",
    text,
  })

describe("sms flow policy", () => {
  test("sms supports sendText without buttons and rejects sendImage", () => {
    expect(CHANNEL_FLOW_POLICIES.sms.steps.sendText).toBe(stepSupport.noButtons)
    expect(CHANNEL_FLOW_POLICIES.sms.steps.sendImage).toBe(
      stepSupport.unsupported,
    )
  })

  test("publish rejects a sendText of 1601 characters on sms and accepts 1600", () => {
    expect(parseSendText("a".repeat(1600)).error?.issues).toBeUndefined()
    expect(parseSendText("a".repeat(1601)).success).toBe(false)
  })

  test('channelOffersQuickReplies("sms") is false', () => {
    expect(channelOffersQuickReplies("sms")).toBe(false)
  })

  test("CHANNEL_CAPABILITIES.sms.callable is false", () => {
    expect(CHANNEL_CAPABILITIES.sms.callable).toBe(false)
  })
})
