import { describe, expect, test, vi } from "vitest"

const { resolveIncomingTextRouting } = await import(
  "../src/integration/routing"
)

const conversation = {
  id: "conversation-1",
  workspaceId: "workspace-1",
  additionalAttributes: {},
}

const stepChallenge = { type: "step", data: { stepId: "step-1" } }
const quickReplyChallenge = {
  type: "quickReply",
  data: { stepId: "step-2" },
}

const withChallenge = (challenge: unknown) => ({
  ...conversation,
  additionalAttributes: { challenge },
})

const route = (props: {
  conversation: unknown
  channel?: string
  active?: boolean
}) =>
  resolveIncomingTextRouting({
    conversation: props.conversation as never,
    channel: props.channel,
    hasActionableInput: true,
    hasText: true,
    isConversationActive: vi.fn(async () => props.active ?? true),
  })

describe("voice inbound routing", () => {
  test("voice text without step challenge routes to none", async () => {
    await expect(route({ conversation, channel: "voice" })).resolves.toEqual({
      type: "none",
    })
    // A paused bot does not re-enter handoff on a call either.
    await expect(
      route({ conversation, channel: "voice", active: false }),
    ).resolves.toEqual({ type: "none" })
  })

  test("voice text with step challenge routes to challenge", async () => {
    const challenged = withChallenge(stepChallenge)
    await expect(
      route({ conversation: challenged, channel: "voice" }),
    ).resolves.toEqual({
      type: "challenge",
      conversation: challenged,
      challenge: stepChallenge,
    })
  })

  test("voice text with quickReply challenge routes to none", async () => {
    await expect(
      route({
        conversation: withChallenge(quickReplyChallenge),
        channel: "voice",
      }),
    ).resolves.toEqual({ type: "none" })
  })

  test("voice text with step challenge on a paused bot routes to none", async () => {
    await expect(
      route({
        conversation: withChallenge(stepChallenge),
        channel: "voice",
        active: false,
      }),
    ).resolves.toEqual({ type: "none" })
  })

  test("messenger text unchanged → automatedResponse", async () => {
    await expect(
      route({ conversation, channel: "messenger" }),
    ).resolves.toEqual({ type: "automatedResponse", conversation })
    const challenged = withChallenge(quickReplyChallenge)
    await expect(
      route({ conversation: challenged, channel: "messenger" }),
    ).resolves.toEqual({
      type: "challenge",
      conversation: challenged,
      challenge: quickReplyChallenge,
    })
    await expect(
      route({ conversation, channel: "messenger", active: false }),
    ).resolves.toEqual({ type: "handoffReentry", conversation })
  })
})
