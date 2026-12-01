import type { ChannelType } from "@chatbotx.io/utils/channel"
import { describe, expect, it } from "vitest"
import {
  CLOSED_SEND_OPTION_STEP_TYPE,
  CLOSED_SEND_OPTIONS,
  closedSendOptionStepTypes,
  MESSAGING_WINDOW_POLICY,
  resolveMessagingWindow,
} from "../src/lib/shared/messaging-window"

const H = 60 * 60 * 1000
const DAY = 24 * H
const last = new Date("2026-01-01T00:00:00Z")
const at = (ms: number) => last.getTime() + ms
const NOW = new Date("2026-01-31T00:00:00Z")
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const resolve = (
  channel: Parameters<typeof resolveMessagingWindow>[0]["channel"],
  ms: number,
) =>
  resolveMessagingWindow({
    channel,
    isDirect: true,
    lastIncomingMessageAt: last,
    now: at(ms),
  }).state

describe("resolveMessagingWindow", () => {
  it.each([
    "messenger",
    "instagram",
  ] as const)("%s: open ≤24h, humanAgent ≤7d, closed after", (channel) => {
    expect(resolve(channel, 0)).toBe("open")
    expect(resolve(channel, DAY)).toBe("open")
    expect(resolve(channel, DAY + 1)).toBe("humanAgent")
    expect(resolve(channel, 7 * DAY)).toBe("humanAgent")
    expect(resolve(channel, 7 * DAY + 1)).toBe("closed")
  })

  it("whatsapp: open ≤24h then closed", () => {
    expect(resolve("whatsapp", DAY)).toBe("open")
    expect(resolve("whatsapp", DAY + 1)).toBe("closed")
  })

  it("tiktok: open ≤48h then closed", () => {
    expect(resolve("tiktok", 2 * DAY)).toBe("open")
    expect(resolve("tiktok", 2 * DAY + 1)).toBe("closed")
  })

  it("returns unlimited for channels without a window", () => {
    for (const channel of Object.keys(
      MESSAGING_WINDOW_POLICY,
    ) as ChannelType[]) {
      if (MESSAGING_WINDOW_POLICY[channel] === null) {
        expect(resolve(channel, 100 * DAY)).toBe("unlimited")
      }
    }
  })

  it("returns notApplicable for comment conversations", () => {
    expect(
      resolveMessagingWindow({
        channel: "messenger",
        isDirect: false,
        lastIncomingMessageAt: last,
        now: at(100 * DAY),
      }).state,
    ).toBe("notApplicable")
  })

  it.each([null, undefined, "not-a-date"])("returns unknown for %s", (v) => {
    expect(
      resolveMessagingWindow({
        channel: "whatsapp",
        isDirect: true,
        lastIncomingMessageAt: v,
      }).state,
    ).toBe("unknown")
  })

  it("reports changesAt and closesAt", () => {
    const open = resolveMessagingWindow({
      channel: "messenger",
      isDirect: true,
      lastIncomingMessageAt: last,
      now: at(H),
    })
    expect(open.changesAt?.getTime()).toBe(at(DAY))
    expect(open.closesAt?.getTime()).toBe(at(7 * DAY))

    const wa = resolveMessagingWindow({
      channel: "whatsapp",
      isDirect: true,
      lastIncomingMessageAt: last.toISOString(),
      now: at(H),
    })
    expect(wa.changesAt?.getTime()).toBe(at(DAY))
    expect(wa.closesAt?.getTime()).toBe(at(DAY))

    const closed = resolveMessagingWindow({
      channel: "whatsapp",
      isDirect: true,
      lastIncomingMessageAt: last,
      now: at(2 * DAY),
    })
    expect(closed.changesAt).toBeNull()
    expect(closed.closesAt).toBeNull()
  })
})

const resolveOptions = (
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
  it.each([
    ["whatsapp", ["whatsappTemplate", "whatsappTemplateFlow"]],
    ["messenger", ["messengerTemplateFlow"]],
    ["instagram", []],
    ["tiktok", []],
  ] as const)("%s lists %j in every state", (channel, expected) => {
    for (const ms of [1 * H, 30 * H, 10 * 24 * H, null]) {
      expect(resolveOptions(channel, ms).closedSendOptions).toEqual(expected)
    }
  })

  it("reports the state alongside the options", () => {
    expect(resolveOptions("whatsapp", 25 * H)).toMatchObject({
      state: "closed",
      closedSendOptions: ["whatsappTemplate", "whatsappTemplateFlow"],
    })
    expect(resolveOptions("messenger", 3 * 24 * H).state).toBe("humanAgent")
  })

  it("is empty when the channel has no window", () => {
    expect(resolveOptions("telegram", 100 * H)).toMatchObject({
      state: "unlimited",
      closedSendOptions: [],
    })
  })

  it("is empty for a comment conversation", () => {
    expect(resolveOptions("messenger", 100 * H, false)).toMatchObject({
      state: "notApplicable",
      closedSendOptions: [],
    })
  })

  it("maps each flow option to the first-step type it requires", () => {
    expect(CLOSED_SEND_OPTION_STEP_TYPE).toEqual({
      whatsappTemplateFlow: "sendWaTemplateMessage",
      messengerTemplateFlow: "sendMessengerTemplateMessage",
    })
  })
})

describe("closedSendOptionStepTypes", () => {
  it("returns the first-step types behind the given options, skipping template-only ones", () => {
    expect(closedSendOptionStepTypes(["whatsappTemplate"])).toEqual([])
    expect(
      closedSendOptionStepTypes(["whatsappTemplate", "whatsappTemplateFlow"]),
    ).toEqual(["sendWaTemplateMessage"])
    expect(closedSendOptionStepTypes([...CLOSED_SEND_OPTIONS])).toEqual([
      "sendWaTemplateMessage",
      "sendMessengerTemplateMessage",
    ])
  })
})
