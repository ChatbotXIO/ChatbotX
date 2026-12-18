import type { IntegrationJobRunChallenge } from "@chatbotx.io/worker-config"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  detectConversationAndContactInbox: vi.fn(),
  detectFlowVersion: vi.fn(),
  runStepsAndQuickReplies: vi.fn(async () => undefined),
  emit: vi.fn(),
  runQuickReplyChallenge: vi.fn(async () => undefined),
  initVariables: vi.fn(() => ({ conversation: {} })),
  SdkException: class SdkException extends Error {},
  consumeStepChallenge: vi.fn(),
  findConversation: vi.fn(),
  findMessage: vi.fn(),
  routeIncomingInput: vi.fn(async () => undefined),
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    consumeStepChallenge: mocks.consumeStepChallenge,
    findByUncached: mocks.findConversation,
  },
  messageService: { findWithAttachments: mocks.findMessage },
}))

vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("../src/integration/handlers/route-incoming-input", () => ({
  routeIncomingInput: mocks.routeIncomingInput,
}))

vi.mock("@chatbotx.io/event-bus", () => ({
  emit: mocks.emit,
}))

vi.mock("@chatbotx.io/sdk", () => ({
  initVariables: mocks.initVariables,
  SdkException: mocks.SdkException,
  // Mirror of the real pure helper — the module is fully mocked here.
  resolveSourceScopedIdentityMatch: async <T>(
    identity: { sourceId: string; sourceUserId?: string | null },
    lookup: (
      where: { sourceId: string } | { sourceUserId: string },
    ) => Promise<T | undefined>,
  ) => {
    const bySourceId = await lookup({ sourceId: identity.sourceId })
    if (bySourceId || !identity.sourceUserId) {
      return bySourceId
        ? { row: bySourceId, matchedBy: "sourceId" as const }
        : undefined
    }
    const bySourceUserId = await lookup({
      sourceUserId: identity.sourceUserId,
    })
    return bySourceUserId
      ? { row: bySourceUserId, matchedBy: "sourceUserId" as const }
      : undefined
  },
}))

vi.mock("../src/lib/db", () => ({
  detectConversationAndContactInbox: mocks.detectConversationAndContactInbox,
  detectFlowVersion: mocks.detectFlowVersion,
}))

vi.mock("../src/integration/handlers/flow", () => ({
  runStepsAndQuickReplies: mocks.runStepsAndQuickReplies,
}))

vi.mock("../src/integration/handlers/quick-reply-resume", () => ({
  runQuickReplyChallenge: mocks.runQuickReplyChallenge,
}))

const { runChallenge } = await import("../src/integration/handlers/challenge")

function makeChallenge(
  overrides: Partial<IntegrationJobRunChallenge["data"]> = {},
): IntegrationJobRunChallenge["data"] {
  const { challenge: challengeOverrides, ...rest } = overrides
  const challengeData = {
    flowId: "flow-1",
    flowVersionId: "flow-version-1",
    nodeId: "node-1",
    stepId: "step-1",
    attempts: 2,
    lastAttemptAt: new Date("2026-01-01T00:00:00Z"),
    ...challengeOverrides?.data,
  }

  return {
    conversationId: "conversation-1",
    contactInboxId: "contact-inbox-1",
    challenge: {
      type: "step",
      ...challengeOverrides,
      data: challengeData,
    },
    ...rest,
  }
}

describe("runChallenge", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.detectConversationAndContactInbox.mockResolvedValue({
      conversation: {
        id: "conversation-1",
        workspaceId: "workspace-1",
        contactId: "contact-1",
      },
      contactInbox: {
        id: "contact-inbox-1",
        channel: "messenger",
      },
    })
    mocks.detectFlowVersion.mockResolvedValue({
      flowVersion: {
        id: "flow-version-1",
        flowId: "flow-1",
        nodes: [
          {
            id: "node-1",
            data: {
              details: {
                steps: [{ id: "step-1" }],
              },
            },
          },
        ],
      },
      useLatestFlowVersion: false,
    })
  })

  test("resumes challenge from the stored step", async () => {
    await expect(runChallenge(makeChallenge())).resolves.toBeUndefined()

    expect(mocks.runStepsAndQuickReplies).toHaveBeenCalledWith(
      expect.objectContaining({
        startFromStepId: "step-1",
      }),
    )
  })

  test("passes the node id so the remaining steps resume in the same node", async () => {
    await runChallenge(makeChallenge())

    expect(mocks.runStepsAndQuickReplies).toHaveBeenCalledWith(
      expect.objectContaining({
        targetId: "node-1",
        targetNodeId: "node-1",
      }),
    )
  })

  test("a typed reply is a contact-initiated run and carries no resolution", async () => {
    await runChallenge(makeChallenge({ messageId: "msg-1" }))

    const run = (
      mocks.runStepsAndQuickReplies.mock.calls[0] as unknown[]
    )[0] as {
      startedByContactMessage: boolean
      triggerMessageId: string
      ctx: { variables: { conversation: Record<string, unknown> } }
    }
    expect(run.startedByContactMessage).toBe(true)
    expect(run.triggerMessageId).toBe("msg-1")
    expect(run.ctx.variables.conversation).not.toHaveProperty(
      "challengeResolution",
    )
  })

  test("exposes the deadline origin and challenge id to the step when the challenge has them", async () => {
    const startedAt = new Date("2025-12-31T00:00:00Z")

    await runChallenge(
      makeChallenge({
        challenge: {
          data: { startedAt, challengeId: "challenge-1" },
        } as IntegrationJobRunChallenge["data"]["challenge"],
      }),
    )

    const run = (
      mocks.runStepsAndQuickReplies.mock.calls[0] as unknown[]
    )[0] as {
      ctx: { variables: { conversation: Record<string, unknown> } }
    }
    expect(run.ctx.variables.conversation).toMatchObject({
      challengeAttempts: { value: 2 },
      challengeStartedAt: { type: "date", value: startedAt },
      challengeId: { type: "string", value: "challenge-1" },
    })
  })

  test("a legacy challenge exposes neither, so the step falls back to the last attempt", async () => {
    await runChallenge(makeChallenge())

    const run = (
      mocks.runStepsAndQuickReplies.mock.calls[0] as unknown[]
    )[0] as {
      ctx: { variables: { conversation: Record<string, unknown> } }
    }
    expect(run.ctx.variables.conversation).not.toHaveProperty(
      "challengeStartedAt",
    )
    expect(run.ctx.variables.conversation).not.toHaveProperty("challengeId")
  })

  test("delegates a quickReply challenge and does not re-run the node", async () => {
    await runChallenge({
      conversationId: "conversation-1",
      contactInboxId: "contact-inbox-1",
      challenge: {
        type: "quickReply",
        data: {
          flowId: "flow-1",
          nodeId: "node-1",
          attempts: 0,
          maxRetries: 3,
          sentAt: new Date(),
        },
      },
    })

    expect(mocks.runQuickReplyChallenge).toHaveBeenCalledOnce()
    expect(mocks.runStepsAndQuickReplies).not.toHaveBeenCalled()
  })

  test("ignores an unknown challenge type without resolving a flow", async () => {
    await expect(
      runChallenge({
        conversationId: "conversation-1",
        contactInboxId: "contact-inbox-1",
        challenge: { type: "somethingNew", data: {} },
      } as unknown as IntegrationJobRunChallenge["data"]),
    ).resolves.toBeUndefined()

    expect(mocks.runQuickReplyChallenge).not.toHaveBeenCalled()
    expect(mocks.detectFlowVersion).not.toHaveBeenCalled()
    expect(mocks.runStepsAndQuickReplies).not.toHaveBeenCalled()
  })
})

describe("runChallenge when the question's flow, node or step is gone", () => {
  const messageCreatedAt = new Date("2026-12-18T07:28:00.000Z")
  const currentConversation = {
    id: "conversation-1",
    workspaceId: "workspace-1",
    additionalAttributes: {},
  }
  const message = {
    id: "msg-1",
    senderType: "contact",
    text: "giá bao nhiêu",
  }
  const reply = () => makeChallenge({ messageId: "msg-1", messageCreatedAt })

  const flowWithNode = (node: unknown) => ({
    flowVersion: { id: "flow-version-1", flowId: "flow-1", nodes: [node] },
    useLatestFlowVersion: false,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.detectConversationAndContactInbox.mockResolvedValue({
      conversation: {
        id: "conversation-1",
        workspaceId: "workspace-1",
        contactId: "contact-1",
      },
      contactInbox: {
        id: "contact-inbox-1",
        channel: "messenger",
        inboxId: "inbox-1",
      },
    })
    mocks.detectFlowVersion.mockRejectedValue(
      new mocks.SdkException("FlowVersion not found"),
    )
    mocks.consumeStepChallenge.mockResolvedValue(true)
    mocks.findConversation.mockResolvedValue(currentConversation)
    mocks.findMessage.mockResolvedValue(message)
  })

  test.each([
    ["the flow is deleted or turned off", () => undefined],
    [
      "the node is gone",
      () =>
        mocks.detectFlowVersion.mockResolvedValue(
          flowWithNode({ id: "node-2", data: { details: { steps: [] } } }),
        ),
    ],
    [
      "the step is gone",
      () =>
        mocks.detectFlowVersion.mockResolvedValue(
          flowWithNode({
            id: "node-1",
            data: { details: { steps: [{ id: "step-2" }] } },
          }),
        ),
    ],
  ])("clears the question and routes the reply to Keywords and AI when %s", async (_name, arrange) => {
    arrange()
    const data = reply()

    await expect(runChallenge(data)).resolves.toBeUndefined()

    expect(mocks.consumeStepChallenge).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      conversationId: "conversation-1",
      challenge: data.challenge,
    })
    expect(mocks.findMessage).toHaveBeenCalledWith({
      id: "msg-1",
      createdAt: messageCreatedAt,
      workspaceId: "workspace-1",
      conversationId: "conversation-1",
    })
    expect(mocks.routeIncomingInput).toHaveBeenCalledWith({
      conversation: currentConversation,
      message,
      inboxChannel: "messenger",
      inboxId: "inbox-1",
      isFromContact: true,
      isNotPostbackOrQuickReply: true,
    })
    expect(mocks.runStepsAndQuickReplies).not.toHaveBeenCalled()
  })

  test("clears before routing, so a retry after a failed route finds the question gone", async () => {
    const order: string[] = []
    mocks.consumeStepChallenge.mockImplementation(() => {
      order.push("clear")
      return Promise.resolve(true)
    })
    mocks.routeIncomingInput.mockImplementationOnce(() => {
      order.push("route")
      return Promise.reject(new Error("connection reset"))
    })

    await expect(runChallenge(reply())).rejects.toThrow("connection reset")
    expect(order).toEqual(["clear", "route"])

    mocks.consumeStepChallenge.mockResolvedValue(false)
    await expect(runChallenge(reply())).resolves.toBeUndefined()
    expect(mocks.routeIncomingInput).toHaveBeenCalledTimes(2)
  })

  test("still routes its own reply when another job already cleared the question", async () => {
    mocks.consumeStepChallenge.mockResolvedValue(false)

    await runChallenge(reply())

    expect(mocks.routeIncomingInput).toHaveBeenCalledOnce()
  })

  test("does not answer a question asked after the reply was sent", async () => {
    mocks.findConversation.mockResolvedValue({
      ...currentConversation,
      additionalAttributes: {
        challenge: {
          type: "step",
          data: { ...reply().challenge.data, challengeId: "challenge-2" },
        },
      },
    })

    await runChallenge(reply())

    expect(mocks.findMessage).not.toHaveBeenCalled()
    expect(mocks.routeIncomingInput).not.toHaveBeenCalled()
  })

  test("routes nothing when the reply is no longer stored", async () => {
    mocks.findMessage.mockResolvedValue(null)

    await expect(runChallenge(reply())).resolves.toBeUndefined()

    expect(mocks.routeIncomingInput).not.toHaveBeenCalled()
  })

  test("a failed clear fails the job without routing, so it retries", async () => {
    mocks.consumeStepChallenge.mockRejectedValue(new Error("connection reset"))

    await expect(runChallenge(reply())).rejects.toThrow("connection reset")

    expect(mocks.routeIncomingInput).not.toHaveBeenCalled()
  })

  test("a temporary error reading the flow keeps the question and fails the job, so it retries", async () => {
    mocks.detectFlowVersion.mockRejectedValue(new Error("connection reset"))

    await expect(runChallenge(reply())).rejects.toThrow("connection reset")

    expect(mocks.consumeStepChallenge).not.toHaveBeenCalled()
    expect(mocks.routeIncomingInput).not.toHaveBeenCalled()
  })
})
