import { beforeEach, describe, expect, it, vi } from "vitest"

const findNodes = vi.fn()

vi.mock("../src/flow/service", () => ({
  flowService: {
    findActiveCurrentVersionNodes: (...args: unknown[]) => findNodes(...args),
  },
}))

const { assertManualSendWindowOpen } = await import(
  "../src/message/assert-manual-send-window-open"
)

const HOUR = 60 * 60 * 1000
const ago = (ms: number) => new Date(Date.now() - ms)

const check = (
  channel: string,
  lastIncomingMs: number | null,
  opts: {
    sendFrom?: "inbox" | "api" | null
    sourceId?: string | null
    input?: { flowId?: string; nodeId?: string }
  } = {},
) =>
  assertManualSendWindowOpen({
    workspaceId: "w1",
    conversation: { sourceId: opts.sourceId ?? null },
    contactInbox: {
      channel,
      lastIncomingMessageAt:
        lastIncomingMs === null ? null : ago(lastIncomingMs),
    },
    input: opts.input ?? {},
    sendFrom: opts.sendFrom === null ? undefined : (opts.sendFrom ?? "api"),
  })

describe("assertManualSendWindowOpen", () => {
  beforeEach(() => {
    findNodes.mockReset()
  })

  it.each([
    ["whatsapp", 25 * HOUR],
    ["tiktok", 49 * HOUR],
    ["messenger", 8 * 24 * HOUR],
    ["instagram", 8 * 24 * HOUR],
  ])("rejects a manual %s send when closed", async (channel, ms) => {
    await expect(check(channel, ms)).rejects.toMatchObject({
      code: "messagingWindowClosed",
      httpStatusCode: 409,
    })
  })

  it.each([
    ["whatsapp", 23 * HOUR],
    ["tiktok", 30 * HOUR],
    ["messenger", 3 * 24 * HOUR],
    ["whatsapp", null],
    ["telegram", 100 * 24 * HOUR],
  ])("lets a %s send through (open/humanAgent/unknown/unlimited)", async (channel, ms) => {
    await expect(check(channel, ms)).resolves.toBeUndefined()
  })

  it("does not apply to comment conversations", async () => {
    await expect(
      check("messenger", 30 * 24 * HOUR, { sourceId: "comment:1" }),
    ).resolves.toBeUndefined()
  })

  it("does not apply to automation sends", async () => {
    await expect(
      check("whatsapp", 25 * HOUR, { sendFrom: null }),
    ).resolves.toBeUndefined()
  })

  it("allows a closed-window template-first flow", async () => {
    findNodes.mockResolvedValue([
      {
        id: "start",
        data: {
          isStartNode: true,
          details: { steps: [{ stepType: "sendWaTemplateMessage" }] },
        },
      },
    ])
    await expect(
      check("whatsapp", 25 * HOUR, { input: { flowId: "f1" } }),
    ).resolves.toBeUndefined()
  })

  it("rejects a closed-window flow that starts with free-form text", async () => {
    findNodes.mockResolvedValue([
      {
        id: "start",
        data: {
          isStartNode: true,
          details: { steps: [{ stepType: "sendText" }] },
        },
      },
    ])
    await expect(
      check("whatsapp", 25 * HOUR, { input: { flowId: "f1" } }),
    ).rejects.toMatchObject({ code: "messagingWindowClosed" })
  })

  const flowStartingWith = (stepType: string) => {
    findNodes.mockResolvedValue([
      {
        id: "start",
        data: { isStartNode: true, details: { steps: [{ stepType }] } },
      },
    ])
  }

  it("allows a closed Messenger window for a Messenger-template flow", async () => {
    flowStartingWith("sendMessengerTemplateMessage")
    await expect(
      check("messenger", 8 * 24 * HOUR, { input: { flowId: "f1" } }),
    ).resolves.toBeUndefined()
  })

  it("rejects a WhatsApp-template flow on a closed Messenger window", async () => {
    flowStartingWith("sendWaTemplateMessage")
    await expect(
      check("messenger", 8 * 24 * HOUR, { input: { flowId: "f1" } }),
    ).rejects.toMatchObject({ code: "messagingWindowClosed" })
  })

  it("rejects any flow on a closed Instagram window", async () => {
    flowStartingWith("sendMessengerTemplateMessage")
    await expect(
      check("instagram", 8 * 24 * HOUR, { input: { flowId: "f1" } }),
    ).rejects.toMatchObject({ code: "messagingWindowClosed" })
  })

  it("allows the WA_TM01 legacy alias as the first step", async () => {
    flowStartingWith("WA_TM01")
    await expect(
      check("whatsapp", 25 * HOUR, { input: { flowId: "f1" } }),
    ).resolves.toBeUndefined()
  })

  it("rejects text followed by a template", async () => {
    findNodes.mockResolvedValue([
      {
        id: "start",
        data: {
          isStartNode: true,
          details: {
            steps: [
              { stepType: "sendText" },
              { stepType: "sendWaTemplateMessage" },
            ],
          },
        },
      },
    ])
    await expect(
      check("whatsapp", 25 * HOUR, { input: { flowId: "f1" } }),
    ).rejects.toMatchObject({ code: "messagingWindowClosed" })
  })
})
