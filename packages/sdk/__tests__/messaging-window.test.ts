import { describe, expect, test } from "vitest"
import {
  CLOSED_SEND_OPTION_STEP_TYPE,
  resolveMessagingWindow,
} from "../src/lib/shared/messaging-window"

const HOUR = 60 * 60 * 1000
const NOW = new Date("2026-01-31T00:00:00Z")
const ago = (ms: number) => new Date(NOW.getTime() - ms)

const resolve = (
  channel: Parameters<typeof resolveMessagingWindow>[0]["channel"],
  lastIncomingMs: number | null,
  isDirect = true,
) =>
  resolveMessagingWindow({
    channel,
    isDirect,
    lastIncomingMessageAt: lastIncomingMs === null ? null : ago(lastIncomingMs),
    now: NOW,
  })

describe("resolveMessagingWindow closedSendOptions", () => {
  test.each([
    ["whatsapp", ["whatsappTemplate", "whatsappTemplateFlow"]],
    ["messenger", ["messengerTemplateFlow"]],
    ["instagram", []],
    ["tiktok", []],
  ] as const)("%s lists %j in every state", (channel, expected) => {
    for (const ms of [1 * HOUR, 30 * HOUR, 10 * 24 * HOUR, null]) {
      expect(resolve(channel, ms).closedSendOptions).toEqual(expected)
    }
  })

  test("reports the state alongside the options", () => {
    expect(resolve("whatsapp", 25 * HOUR)).toMatchObject({
      state: "closed",
      closedSendOptions: ["whatsappTemplate", "whatsappTemplateFlow"],
    })
    expect(resolve("messenger", 3 * 24 * HOUR).state).toBe("humanAgent")
  })

  test("is empty when the channel has no window", () => {
    expect(resolve("telegram", 100 * HOUR)).toMatchObject({
      state: "unlimited",
      closedSendOptions: [],
    })
  })

  test("is empty for a comment conversation", () => {
    expect(resolve("messenger", 100 * HOUR, false)).toMatchObject({
      state: "notApplicable",
      closedSendOptions: [],
    })
  })

  test("maps each flow option to the first-step type it requires", () => {
    expect(CLOSED_SEND_OPTION_STEP_TYPE).toEqual({
      whatsappTemplateFlow: "sendWaTemplateMessage",
      messengerTemplateFlow: "sendMessengerTemplateMessage",
    })
  })
})
