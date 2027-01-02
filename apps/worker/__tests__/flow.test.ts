import type { FlowVersionModel } from "@chatbotx.io/database/types"
import type {
  BaseStepSchema,
  ButtonStepProps,
  EdgeSchema,
  FlowNode,
  StepType,
} from "@chatbotx.io/flow-config"
import { encodeButtonPayload, stepTypes } from "@chatbotx.io/flow-config"
import { SdkException } from "@chatbotx.io/sdk"
import type { IntegrationJobRunFlowNode } from "@chatbotx.io/worker-config"
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type Mock,
  test,
  vi,
} from "vitest"

// --- mocks ---

const integrationQueueAdd = vi.fn(async () => undefined)
const chatQueueAdd = vi.fn(async () => undefined)
const stateContinuationJobIdPattern = /^flow-state-[a-f0-9]{64}$/
const detectConversationAndContactInbox = vi.fn()
const detectFlowVersion = vi.fn()
const findSendableBroadcast = vi.fn()
const resolveSendAfterBroadcastStop = vi.fn()
const applyWhatsappFlowResponseSideEffects = vi.fn(async () => undefined)

const recordContactActivity = vi.fn(async (..._args: unknown[]) => true)
const resolveSmsDeliveryTarget = vi.fn(
  async (..._args: unknown[]) => undefined as unknown,
)

vi.mock("@chatbotx.io/business", () => ({
  resolveSmsDeliveryTarget: (...args: unknown[]) =>
    resolveSmsDeliveryTarget(...args),
  contactActivityService: {
    record: (...args: unknown[]) => recordContactActivity(...args),
  },
  broadcastService: {
    findSendableBroadcast: (...args: unknown[]) =>
      findSendableBroadcast(...args),
    resolveSendAfterBroadcastStop: (...args: unknown[]) =>
      resolveSendAfterBroadcastStop(...args),
  },
}))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
  return {
    ...actual,
    IntegrationJobAction: {
      messageStatus: "messageStatus",
      runFlowPostback: "runFlowPostback",
      runFlowQuickReply: "runFlowQuickReply",
      sendFlow: "sendFlow",
    },
    integrationQueue: { add: integrationQueueAdd },
    ChatJobAction: { sendFlowMessage: "sendFlowMessage" },
    chatQueue: { add: chatQueueAdd },
  }
})

vi.mock("@chatbotx.io/database/client", () => ({
  db: { query: {}, update: vi.fn(), insert: vi.fn() },
  eq: vi.fn(),
}))

// Any action carrying a button ID goes through the rich-response fallback
// before the flow is consulted, so it has to resolve to "no rich response".
const findRichResponseByButton = vi.fn(
  async (..._args: unknown[]) => null as unknown,
)
const handlePollTap = vi.fn(async (..._args: unknown[]) => undefined)
vi.mock("../src/integration/handlers/poll", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/integration/handlers/poll")>()
  return {
    ...actual,
    handlePollTap: (...args: unknown[]) => handlePollTap(...args),
  }
})
vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: async () => ({ findRichResponseByButton }),
}))
vi.mock("@chatbotx.io/automated-response", () => ({
  automatedResponseService: { enqueue: vi.fn(async () => undefined) },
}))

// Passthrough the real schema: a transitive dependency imports `createSelectSchema`
// from this barrel at module load, so an empty mock breaks the import graph. The
// schema is pure table/zod definitions (no DB connection), safe to load for real.
vi.mock("@chatbotx.io/database/schema", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/database/schema")>()
  return { ...actual }
})
const armQuickReplySettings = vi.fn(async (..._args: unknown[]) => undefined)
const clearQuickReplyPendingOnFlowEntry = vi.fn(
  async (..._args: unknown[]) => undefined,
)
const clearQuickReplyChallengeOnTap = vi.fn(
  async (..._args: unknown[]) => undefined,
)
const clearVoiceStepChallengeOnTap = vi.fn(
  async (..._args: unknown[]) => undefined,
)
vi.mock("../src/integration/handlers/whatsapp-flow-response", () => ({
  applyWhatsappFlowResponseSideEffects: (...args: unknown[]) =>
    applyWhatsappFlowResponseSideEffects(...args),
}))

vi.mock("../src/integration/handlers/quick-reply-settings", () => ({
  armQuickReplySettings: (...args: unknown[]) => armQuickReplySettings(...args),
  clearQuickReplyPendingOnFlowEntry: (...args: unknown[]) =>
    clearQuickReplyPendingOnFlowEntry(...args),
  clearQuickReplyChallengeOnTap: (...args: unknown[]) =>
    clearQuickReplyChallengeOnTap(...args),
  clearVoiceStepChallengeOnTap: (...args: unknown[]) =>
    clearVoiceStepChallengeOnTap(...args),
}))
vi.mock("../src/lib/logger", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))
vi.mock("../src/lib/db", () => ({
  detectConversationAndContactInbox,
  detectFlowVersion,
}))
vi.mock("@chatbotx.io/event-bus", () => ({
  emit: vi.fn(async () => undefined),
}))
vi.mock("@chatbotx.io/events", () => ({}))
vi.mock("@chatbotx.io/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/sdk")>()
  return {
    ...actual,
    initVariables: vi.fn(() => ({ conversation: {} })),
  }
})

// --- imports after mocks ---

const {
  executeMultipleSteps,
  MAX_NODE_EXECUTIONS,
  runFlowNode,
  runFlowPostback,
  runFlowQuickReply,
  seekConnectedNode,
  runStepsAndQuickReplies,
} = await import("../src/integration/handlers/flow")
const { logger } = await import("../src/lib/logger")
const { emit } = await import("@chatbotx.io/event-bus")

// --- helpers ---

function makeFlowVersion(
  nodes: FlowNode[] = [],
  edges: EdgeSchema[] = [],
): FlowVersionModel {
  return {
    id: "fv-1",
    flowId: "flow-1",
    nodes: nodes as unknown as FlowVersionModel["nodes"],
    edges: edges as unknown as FlowVersionModel["edges"],
  } as FlowVersionModel
}

function makeConversation() {
  return {
    id: "conv-1",
    workspaceId: "ws-1",
    contactId: "contact-1",
    additionalAttributes: {},
  } as never
}

function makeContactInbox() {
  return { id: "ci-1", contactId: "contact-1", channel: "messenger" } as never
}

function makeBaseProps(
  flowVersion = makeFlowVersion(),
  targetNodeId = "node-1",
): any {
  return {
    conversation: makeConversation(),
    contactInbox: makeContactInbox(),
    flowVersion,
    useLatestFlowVersion: false,
    targetType: "node" as const,
    targetId: targetNodeId,
    targetNodeId,
    ctx: { variables: { conversation: {}, workflow: {}, contact: {} } },
  }
}

function makeStep(
  stepType = "sendText",
  states: BaseStepSchema["states"] = [],
): BaseStepSchema {
  return { id: "step-1", stepType: stepType as never, states } as BaseStepSchema
}

function makeQuickReply(id = "qr-1", label = "Yes"): ButtonStepProps {
  return { id, label, buttonType: null, beforeStep: null, steps: [] }
}

function mockSpy(obj: unknown, name: string): Mock {
  return vi.spyOn(obj as never, name as never) as unknown as Mock
}

// --- tests ---

describe("flow action decoding", () => {
  beforeEach(() => {
    integrationQueueAdd.mockClear()
    vi.mocked(logger.warn).mockClear()
    detectConversationAndContactInbox.mockReset()
    detectConversationAndContactInbox.mockResolvedValue({
      conversation: makeConversation(),
      contactInbox: makeContactInbox(),
    })
  })

  test("runFlowPostback skips undecodable action without enqueueing", async () => {
    await expect(
      runFlowPostback({
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        action: "foreign-postback",
        ref: null,
      }),
    ).resolves.toBeUndefined()

    expect(integrationQueueAdd).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      {
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        action: "foreign-postback",
      },
      "runFlowPostback: could not decode action payload, skipping",
    )
  })

  test("runFlowQuickReply skips undecodable action without enqueueing", async () => {
    await expect(
      runFlowQuickReply({
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        action: "foreign-quick-reply",
        ref: null,
      }),
    ).resolves.toBeUndefined()

    expect(integrationQueueAdd).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      {
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        action: "foreign-quick-reply",
      },
      "runFlowQuickReply: could not decode action payload, skipping",
    )
  })
})

describe("flow action channel gating (bare flow ID)", () => {
  // 17-digit numeric snowflake ID, the bare payload a Messenger ad carries.
  const BARE_FLOW_ID = "11612473309626368"

  beforeEach(() => {
    integrationQueueAdd.mockClear()
    chatQueueAdd.mockClear()
    vi.mocked(logger.warn).mockClear()
    detectConversationAndContactInbox.mockReset()
    detectFlowVersion.mockReset()
  })

  function mockChannel(channel: string) {
    detectConversationAndContactInbox.mockResolvedValue({
      conversation: makeConversation(),
      contactInbox: { ...makeContactInbox(), channel },
    })
  }

  // A start node wired to a next node, so a successful bare-ID run is observable
  // as a sendFlow enqueue for the next node.
  function mockStartNodeFlow() {
    const startNode: FlowNode = {
      id: "start-node",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: { name: "Start", isStartNode: true, details: { steps: [] } },
    }
    const nextNode: FlowNode = {
      id: "node-2",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: { name: "Next", isStartNode: false, details: { steps: [] } },
    }
    const edges: EdgeSchema[] = [
      {
        id: "e1",
        source: "start-node",
        sourceHandle: "start-node",
        target: "node-2",
        targetHandle: "input",
      },
    ]
    detectFlowVersion.mockResolvedValue({
      flowVersion: makeFlowVersion([startNode, nextNode], edges),
      useLatestFlowVersion: true,
    })
  }

  test("messenger bare flow ID postback runs the flow start node", async () => {
    mockChannel("messenger")
    mockStartNodeFlow()

    await runFlowPostback({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: BARE_FLOW_ID,
      ref: null,
    } as never)

    expect(integrationQueueAdd).toHaveBeenCalled()
    const [action, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
    ]
    expect(action).toBe("sendFlow")
    expect(job.data.nodeId).toBe("node-2")
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.anything(),
      "runFlowPostback: could not decode action payload, skipping",
    )
  })

  test("bare payload with a nodeId starts that node, not the start node", async () => {
    mockChannel("messenger")
    const mk = (id: string, isStartNode: boolean): FlowNode => ({
      id,
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: { name: id, isStartNode, details: { steps: [] } },
    })
    detectFlowVersion.mockResolvedValue({
      flowVersion: makeFlowVersion(
        [mk("100", true), mk("555", false), mk("666", false)],
        [
          {
            id: "e1",
            source: "555",
            sourceHandle: "555",
            target: "666",
            targetHandle: "input",
          },
        ],
      ),
      useLatestFlowVersion: true,
    })

    await runFlowPostback({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: encodeButtonPayload({ flowId: BARE_FLOW_ID, nodeId: "555" }),
      ref: null,
    } as never)

    const [action, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
    ]
    expect(action).toBe("sendFlow")
    expect(job.data.nodeId).toBe("666")
  })

  test("non-messenger bare flow ID postback is rejected, never reaching the flow", async () => {
    mockChannel("webchat")
    mockStartNodeFlow()

    await runFlowPostback({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: BARE_FLOW_ID,
      ref: null,
    } as never)

    expect(integrationQueueAdd).not.toHaveBeenCalled()
    expect(detectFlowVersion).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      {
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        action: BARE_FLOW_ID,
      },
      "runFlowPostback: could not decode action payload, skipping",
    )
  })

  test("non-messenger bare flow ID quick reply is rejected", async () => {
    mockChannel("webchat")
    mockStartNodeFlow()

    await runFlowQuickReply({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: BARE_FLOW_ID,
      ref: null,
    } as never)

    expect(integrationQueueAdd).not.toHaveBeenCalled()
    expect(detectFlowVersion).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      {
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        action: BARE_FLOW_ID,
      },
      "runFlowQuickReply: could not decode action payload, skipping",
    )
  })

  test("messenger bare flow ID for a missing flow is a graceful skip, not a throw", async () => {
    mockChannel("messenger")
    detectFlowVersion.mockRejectedValue(
      new SdkException("FlowVersion not found"),
    )

    await expect(
      runFlowPostback({
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        action: BARE_FLOW_ID,
        ref: null,
      } as never),
    ).resolves.toBeUndefined()

    expect(integrationQueueAdd).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      {
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        action: BARE_FLOW_ID,
      },
      "runFlowPostback: bare flow ID could not be resolved, skipping",
    )
  })
})

describe("flow action target resolution", () => {
  const FLOW_ID = "11612473309626368"
  const FLOW_VERSION_ID = "11612473309626369"
  const REPLY_ID = "11612473309626370"

  beforeEach(() => {
    integrationQueueAdd.mockClear()
    chatQueueAdd.mockClear()
    vi.mocked(logger.warn).mockClear()
    findRichResponseByButton.mockClear()
    detectConversationAndContactInbox.mockReset()
    detectFlowVersion.mockReset()
    clearQuickReplyChallengeOnTap.mockClear()
    // WhatsApp, Zalo, Telegram and TikTok all deliver a tapped reply through a
    // single webhook field, so the channel cannot say whether it was a step
    // button or a node quick reply.
    detectConversationAndContactInbox.mockResolvedValue({
      conversation: makeConversation(),
      contactInbox: { ...makeContactInbox(), channel: "whatsapp" },
    })
  })

  function makeNode(id: string, details: Record<string, unknown>): FlowNode {
    return {
      id,
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: { name: id, isStartNode: false, details },
    } as FlowNode
  }

  /** A node holding `details`, wired to node-2 through the tapped reply. */
  function mockFlowWithReply(details: Record<string, unknown>) {
    const edges: EdgeSchema[] = [
      {
        id: "e1",
        source: "node-1",
        sourceHandle: REPLY_ID,
        target: "node-2",
        targetHandle: "input",
      },
    ]
    detectFlowVersion.mockResolvedValue({
      flowVersion: makeFlowVersion(
        [makeNode("node-1", details), makeNode("node-2", { steps: [] })],
        edges,
      ),
      useLatestFlowVersion: true,
    })
  }

  function replyAction() {
    return encodeButtonPayload({
      flowId: FLOW_ID,
      flowVersionId: FLOW_VERSION_ID,
      buttonId: REPLY_ID,
    })
  }

  function expectAdvancedToNextNode() {
    expect(integrationQueueAdd).toHaveBeenCalled()
    const [action, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string; isBulkBroadcast?: boolean } },
    ]
    expect(action).toBe("sendFlow")
    expect(job.data.nodeId).toBe("node-2")
    expect(job.data.isBulkBroadcast).toBeUndefined()
  }

  test("a quick reply tap clears a pending quick reply retry", async () => {
    mockFlowWithReply({
      steps: [],
      quickReplies: [makeQuickReply(REPLY_ID, "Yes")],
    })

    await runFlowQuickReply({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: replyAction(),
      ref: null,
    } as never)

    expect(clearQuickReplyChallengeOnTap).toHaveBeenCalledOnce()
    // On a call the same tap also abandons a pending question (T4).
    expect(clearVoiceStepChallengeOnTap).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: expect.any(String) }),
    )
  })

  test("runFlowPostback advances the flow for a node quick reply", async () => {
    mockFlowWithReply({
      steps: [],
      quickReplies: [makeQuickReply(REPLY_ID, "Yes")],
    })

    await runFlowPostback({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: replyAction(),
      ref: null,
    } as never)

    expectAdvancedToNextNode()
  })

  test.each([
    ["runFlowPostback", runFlowPostback, undefined, true],
    ["runFlowQuickReply", runFlowQuickReply, undefined, true],
    ["runFlowPostback", runFlowPostback, "messageStatus", false],
  ] as const)("%s marks the run message-driven only for a real tap (webhookType %s -> %s)", async (_name, run, webhookType, expected) => {
    mockFlowWithReply({
      steps: [],
      quickReplies: [makeQuickReply(REPLY_ID, "Yes")],
    })

    await run({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: replyAction(),
      ref: null,
      ...(webhookType ? { webhookType } : {}),
    } as never)

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { startedByContactMessage?: boolean } },
    ]
    expect(job.data.startedByContactMessage).toBe(expected)
  })

  test("runFlowPostback still advances the flow for a step button", async () => {
    mockFlowWithReply({
      steps: [
        {
          id: "step-1",
          stepType: "sendText",
          buttons: [makeQuickReply(REPLY_ID, "Buy now")],
        },
      ],
    })

    await runFlowPostback({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: replyAction(),
      ref: null,
    } as never)

    expectAdvancedToNextNode()
  })

  test("runFlowQuickReply advances the flow for a step button", async () => {
    mockFlowWithReply({
      steps: [
        {
          id: "step-1",
          stepType: "sendText",
          buttons: [makeQuickReply(REPLY_ID, "Buy now")],
        },
      ],
    })

    await runFlowQuickReply({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: replyAction(),
      ref: null,
    } as never)

    expectAdvancedToNextNode()
  })

  test("runFlowQuickReply still advances the flow for a node quick reply", async () => {
    mockFlowWithReply({
      steps: [],
      quickReplies: [makeQuickReply(REPLY_ID, "Yes")],
    })

    await runFlowQuickReply({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: replyAction(),
      ref: null,
    } as never)

    expectAdvancedToNextNode()
  })

  test("an action matching no reply is warned about instead of failing silently", async () => {
    mockFlowWithReply({ steps: [], quickReplies: [] })

    await runFlowPostback({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: replyAction(),
      ref: null,
    } as never)

    expect(integrationQueueAdd).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ buttonId: REPLY_ID, flowId: FLOW_ID }),
      "runFlowPostback: action matches no button or quick reply, skipping",
    )
  })

  /**
   * Payloads no longer pin a version, so a tap resolves the flow's published
   * one — which a paused or deleted flow no longer has. Throwing here would
   * retry the job to no effect and eventually dead-letter it.
   */
  test("a tap whose flow no longer resolves is a graceful skip, not a throw", async () => {
    detectFlowVersion.mockRejectedValue(
      new SdkException("FlowVersion not found"),
    )

    await expect(
      runFlowPostback({
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        action: replyAction(),
        ref: null,
      } as never),
    ).resolves.toBeUndefined()

    expect(integrationQueueAdd).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv-1",
        buttonId: REPLY_ID,
        flowId: FLOW_ID,
      }),
      "runFlowPostback: flow version could not be resolved, skipping",
    )
  })

  test("propagates a non-SdkException failure so the job retries", async () => {
    detectFlowVersion.mockRejectedValue(new Error("connection reset"))

    await expect(
      runFlowPostback({
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        action: replyAction(),
        ref: null,
      } as never),
    ).rejects.toThrow("connection reset")
  })
})

describe("seekConnectedNode", () => {
  test("returns target node id when edge matches sourceHandle", () => {
    const flowVersion = makeFlowVersion(
      [],
      [
        {
          id: "e1",
          source: "n1",
          sourceHandle: "state-1",
          target: "n2",
          targetHandle: "input",
        },
      ],
    )
    expect(seekConnectedNode(flowVersion, "state-1")).toBe("n2")
  })

  test("returns undefined when no matching edge", () => {
    const flowVersion = makeFlowVersion([], [])
    expect(seekConnectedNode(flowVersion, "nonexistent")).toBeUndefined()
  })
})

describe("MESSAGE_PRODUCING_STEP_TYPES", () => {
  // Exhaustiveness itself is a compile-time property of
  // `Record<StepType, boolean>` — tsc fails if a new step type is unclassified.
  // What the compiler cannot check is the other direction: a step WIRED to
  // `sendFlowMessage` but marked `false` would be silently denied the anchor.
  test("every step mapped to sendFlowMessage is marked as producing a message", async () => {
    const { STEP_PRODUCES_MESSAGE } = await import(
      "../src/integration/handlers/flow-utils"
    )
    const { flowStepHandlers, sendFlowMessage } = await import(
      "../src/integration/handlers/step"
    )

    const wiredToSendFlowMessage = Object.entries(flowStepHandlers)
      .filter(([, handler]) => handler === sendFlowMessage)
      .map(([stepType]) => stepType)

    const misclassified = wiredToSendFlowMessage.filter(
      (stepType) => !STEP_PRODUCES_MESSAGE[stepType as StepType],
    )

    expect(misclassified).toEqual([])
  })

  // `getUserData` is the case the classification exists for: it sends its
  // prompt from its own handler, so no wiring check can infer it.
  test("marks getUserData as producing a message even though it is not wired to sendFlowMessage", async () => {
    const { STEP_PRODUCES_MESSAGE, MESSAGE_PRODUCING_STEP_TYPES } =
      await import("../src/integration/handlers/flow-utils")
    const { flowStepHandlers, sendFlowMessage } = await import(
      "../src/integration/handlers/step"
    )

    expect(flowStepHandlers[stepTypes.enum.getUserData]).not.toBe(
      sendFlowMessage,
    )
    expect(STEP_PRODUCES_MESSAGE[stepTypes.enum.getUserData]).toBe(true)
    expect(MESSAGE_PRODUCING_STEP_TYPES.has(stepTypes.enum.getUserData)).toBe(
      true,
    )
  })

  // These two also send from their own handler, but through `sendChatMessage`,
  // whose job type carries no `commentAnchor` — so they must NOT claim it.
  // Pinned so the pairing is broken loudly if someone flips them without
  // adding the forwarding.
  test("keeps steps that cannot forward the anchor out of the set", async () => {
    const { STEP_PRODUCES_MESSAGE } = await import(
      "../src/integration/handlers/flow-utils"
    )

    expect(STEP_PRODUCES_MESSAGE[stepTypes.enum.appointmentScheduling]).toBe(
      false,
    )
    expect(STEP_PRODUCES_MESSAGE[stepTypes.enum.questionnaires]).toBe(false)
  })
})

describe("executeMultipleSteps — void handler normalization", () => {
  beforeEach(() => integrationQueueAdd.mockClear())

  test("void-returning handler (no states) does not trigger routing", async () => {
    const step = makeStep("sendText", [])
    const props = { ...makeBaseProps(), steps: [step] }

    await executeMultipleSteps(props)

    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("void-returning handler with no matching state does not enqueue", async () => {
    const stateId = "state-success"
    const step = makeStep("sendText", [{ id: stateId, stateType: "success" }])
    const flowVersion = makeFlowVersion(
      [],
      [
        {
          id: "e1",
          source: "n1",
          sourceHandle: stateId,
          target: "node-next",
          targetHandle: "input",
        },
      ],
    )
    const props = { ...makeBaseProps(flowVersion), steps: [step] }

    await executeMultipleSteps(props)

    // void is treated as success; success state is matched; connected node is enqueued
    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, jobArg] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
    ]
    expect(jobArg.data.nodeId).toBe("node-next")
  })
})

describe("executeMultipleSteps — explicit status routing", () => {
  beforeEach(() => integrationQueueAdd.mockClear())

  test("success status routes to success-connected node", async () => {
    const stateId = "state-ok"
    const step = makeStep("autoAssignConversation", [
      { id: stateId, stateType: "success" },
    ])
    const flowVersion = makeFlowVersion(
      [],
      [
        {
          id: "e1",
          source: "n1",
          sourceHandle: stateId,
          target: "success-node",
          targetHandle: "input",
        },
      ],
    )

    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "autoAssignConversation").mockResolvedValue({
      status: "success",
      result: null,
    })

    const props = { ...makeBaseProps(flowVersion), steps: [step] }
    await executeMultipleSteps(props)

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, jobArg] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
    ]
    expect(jobArg.data.nodeId).toBe("success-node")
  })

  test("keeps a durable execution key and deduplicates a retried state branch", async () => {
    const stateId = "state-ok"
    const step = makeStep("autoAssignConversation", [
      { id: stateId, stateType: "success" },
    ])
    const flowVersion = makeFlowVersion(
      [],
      [
        {
          id: "e1",
          source: "n1",
          sourceHandle: stateId,
          target: "success-node",
          targetHandle: "input",
        },
      ],
    )
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "autoAssignConversation").mockResolvedValue({
      status: "success",
      result: null,
    })

    await executeMultipleSteps({
      ...makeBaseProps(flowVersion),
      flowExecutionKey: "parent-job-1:123",
      nodeVisits: { "node-1": 1 },
      steps: [step],
    })
    await executeMultipleSteps({
      ...makeBaseProps(flowVersion),
      flowExecutionKey: "parent-job-1:123",
      nodeVisits: { "node-1": 1 },
      steps: [step],
    })

    const [, job, firstOptions] = integrationQueueAdd.mock
      .calls[0] as unknown as [
      string,
      { data: { flowExecutionKey?: string; nodeId: string } },
      { jobId?: string },
    ]
    const [, , secondOptions] = integrationQueueAdd.mock
      .calls[1] as unknown as [
      string,
      { data: { flowExecutionKey?: string; nodeId: string } },
      { jobId?: string },
    ]
    expect(job.data).toMatchObject({
      flowExecutionKey: "parent-job-1:123",
      nodeId: "success-node",
    })
    expect(firstOptions.jobId).toMatch(stateContinuationJobIdPattern)
    expect(secondOptions.jobId).toBe(firstOptions.jobId)
  })

  test.each([
    ["a live flow", undefined, undefined],
    ["a broadcast run", { type: "broadcast" }, 5],
    ["a sequence run", { type: "sequenceSchedule" }, 5],
  ] as const)("queues the state continuation of %s with priority %s and keeps its jobId", async (_label, metadata, priority) => {
    const stateId = "state-ok"
    const step = makeStep("autoAssignConversation", [
      { id: stateId, stateType: "success" },
    ])
    const flowVersion = makeFlowVersion(
      [],
      [
        {
          id: "e1",
          source: "n1",
          sourceHandle: stateId,
          target: "success-node",
          targetHandle: "input",
        },
      ],
    )
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "autoAssignConversation").mockResolvedValue({
      status: "success",
      result: null,
    })

    await executeMultipleSteps({
      ...makeBaseProps(flowVersion),
      flowExecutionKey: "parent-job-1:123",
      nodeVisits: { "node-1": 1 },
      metadata,
      steps: [step],
    })

    const [, , options] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      unknown,
      { jobId?: string; priority?: number },
    ]
    expect(options.priority).toBe(priority)
    expect(options.jobId).toMatch(stateContinuationJobIdPattern)
  })

  test("queues a live continuation without a durable key with no priority", async () => {
    const stateId = "state-ok"
    const step = makeStep("autoAssignConversation", [
      { id: stateId, stateType: "success" },
    ])
    const flowVersion = makeFlowVersion(
      [],
      [
        {
          id: "e1",
          source: "n1",
          sourceHandle: stateId,
          target: "success-node",
          targetHandle: "input",
        },
      ],
    )
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "autoAssignConversation").mockResolvedValue({
      status: "success",
      result: null,
    })

    await executeMultipleSteps({ ...makeBaseProps(flowVersion), steps: [step] })

    expect(integrationQueueAdd).toHaveBeenCalledWith(
      "sendFlow",
      expect.anything(),
      {},
    )
  })

  test("error status routes to error-connected node, not success node", async () => {
    const successStateId = "state-ok"
    const errorStateId = "state-err"
    const step = makeStep("autoAssignConversation", [
      { id: successStateId, stateType: "success" },
      { id: errorStateId, stateType: "error" },
    ])
    const flowVersion = makeFlowVersion(
      [],
      [
        {
          id: "e1",
          source: "n1",
          sourceHandle: successStateId,
          target: "success-node",
          targetHandle: "input",
        },
        {
          id: "e2",
          source: "n1",
          sourceHandle: errorStateId,
          target: "error-node",
          targetHandle: "input",
        },
      ],
    )

    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "autoAssignConversation").mockResolvedValue({
      status: "error",
      result: null,
    })

    const props = { ...makeBaseProps(flowVersion), steps: [step] }
    await executeMultipleSteps(props)

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, jobArg] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
    ]
    expect(jobArg.data.nodeId).toBe("error-node")
  })
})

describe("executeMultipleSteps — loop control statuses", () => {
  beforeEach(() => integrationQueueAdd.mockClear())

  test("wait status stops the step loop and returns wait", async () => {
    const step1 = makeStep("wait", [])
    const step2 = makeStep("sendText", [])

    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    const waitSpy = mockSpy(flowStepHandlers, "wait").mockResolvedValue({
      status: "wait",
      result: null,
    })
    const sendSpy = mockSpy(flowStepHandlers, "sendText").mockResolvedValue(
      undefined,
    )

    const props = { ...makeBaseProps(), steps: [step1, step2] }
    const result = await executeMultipleSteps(props)

    expect(result?.status).toBe("wait")
    expect(waitSpy).toHaveBeenCalledOnce()
    expect(sendSpy).not.toHaveBeenCalled()
    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("retry status stops the step loop and returns retry", async () => {
    const step1 = makeStep("getUserData", [])
    const step2 = makeStep("sendText", [])

    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "getUserData").mockResolvedValue({
      status: "retry",
      result: null,
    })
    const sendSpy = mockSpy(flowStepHandlers, "sendText").mockResolvedValue(
      undefined,
    )

    const props = { ...makeBaseProps(), steps: [step1, step2] }
    const result = await executeMultipleSteps(props)

    expect(result?.status).toBe("retry")
    expect(sendSpy).not.toHaveBeenCalled()
  })
})

describe("executeMultipleSteps — nodeId preservation", () => {
  beforeEach(() => {
    chatQueueAdd.mockClear()
    integrationQueueAdd.mockClear()
  })

  test("startAnotherNode jumps to its configured target, not the current node", async () => {
    const step = {
      id: "s1",
      stepType: "startAnotherNode",
      nodeId: "node-2",
    } as unknown as BaseStepSchema

    await executeMultipleSteps({ ...makeBaseProps(), steps: [step] })

    const [action, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
    ]
    expect(action).toBe("sendFlow")
    expect(job.data.nodeId).toBe("node-2")
  })

  test("startExternalNode preserves its own target node and flow", async () => {
    const step = {
      id: "s1",
      stepType: "startExternalNode",
      flowId: "external-flow",
      nodeId: "external-node",
    } as unknown as BaseStepSchema

    await executeMultipleSteps({ ...makeBaseProps(), steps: [step] })

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { flowId: string; nodeId: string } },
    ]
    expect(job.data.flowId).toBe("external-flow")
    expect(job.data.nodeId).toBe("external-node")
  })

  test("message steps still carry their source node id for analytics", async () => {
    const step = {
      id: "s1",
      stepType: "sendText",
      text: "hi",
    } as unknown as BaseStepSchema

    await executeMultipleSteps({ ...makeBaseProps(), steps: [step] })

    const [, job] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { step: { nodeId: string } } },
    ]
    expect(job.data.step.nodeId).toBe("node-1")
  })
})

describe("runStepsAndQuickReplies — default edge enqueues a new job (Part 1)", () => {
  beforeEach(() => integrationQueueAdd.mockClear())

  test("next node reached via default edge is enqueued as a new job, not run inline", async () => {
    const nextNode: FlowNode = {
      id: "node-2",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: {
        name: "Next",
        isStartNode: false,
        details: { steps: [] },
      },
    }
    const edges: EdgeSchema[] = [
      {
        id: "e1",
        source: "node-1",
        sourceHandle: "node-1",
        target: "node-2",
        targetHandle: "input",
      },
    ]
    const flowVersion = makeFlowVersion([nextNode], edges)
    const props = {
      ...makeBaseProps(flowVersion),
      details: { steps: [] },
      triggerNextNode: true,
      sendFrom: "inbox" as const,
    }

    await runStepsAndQuickReplies(props)

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [action, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { flowId: string; nodeId: string; sendFrom?: string } },
    ]
    expect(action).toBe("sendFlow")
    expect(job.data.nodeId).toBe("node-2")
    expect(job.data.flowId).toBe("flow-1")
    expect(job.data.sendFrom).toBe("inbox")
  })

  test("carries the inbox sender to the next node's job", async () => {
    const nextNode = {
      id: "node-2",
      type: "flow",
      data: {
        id: "node-2",
        label: "Next",
        isStartNode: false,
        details: { steps: [] },
      },
    }
    const edges: EdgeSchema[] = [
      {
        id: "e1",
        source: "node-1",
        sourceHandle: "node-1",
        target: "node-2",
        targetHandle: "input",
      },
    ]
    const props = {
      ...makeBaseProps(makeFlowVersion([nextNode], edges)),
      details: { steps: [] },
      triggerNextNode: true,
      sendFrom: "inbox" as const,
      sentByUserId: "user-1",
    }

    await runStepsAndQuickReplies(props)

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { sentByUserId?: string } },
    ]
    expect(job.data.sentByUserId).toBe("user-1")
  })
})

describe("runStepsAndQuickReplies — typing step holds the flow", () => {
  const HOLD_MS = 3000
  const nextNodeEdges: EdgeSchema[] = [
    {
      id: "e1",
      source: "node-1",
      sourceHandle: "node-1",
      target: "node-2",
      targetHandle: "input",
    },
  ]
  const nextNode: FlowNode = {
    id: "node-2",
    position: { x: 0, y: 0 },
    measured: { width: 100, height: 100 },
    data: { name: "Next", isStartNode: false, details: { steps: [] } },
  }
  const typingStep = {
    id: "typing-1",
    stepType: "typing",
    seconds: 3,
  } as unknown as BaseStepSchema
  const textStep = {
    id: "text-1",
    stepType: "sendText",
    text: "hi",
  } as unknown as BaseStepSchema

  let typingSpy: Mock

  beforeEach(async () => {
    integrationQueueAdd.mockClear()
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    typingSpy = mockSpy(flowStepHandlers, "typing").mockResolvedValue({
      status: "success",
      result: null,
      delayNextMs: HOLD_MS,
    })
  })

  afterEach(() => typingSpy.mockRestore())

  const run = (steps: BaseStepSchema[], withEdge: boolean, extra = {}) =>
    runStepsAndQuickReplies({
      ...makeBaseProps(
        makeFlowVersion(
          withEdge ? [nextNode] : [],
          withEdge ? nextNodeEdges : [],
        ),
      ),
      details: { steps },
      triggerNextNode: true,
      ...extra,
    })

  test("the next step's job waits for the typing seconds", async () => {
    await run([typingStep, textStep], false)

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, job, opts] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { startFromStepId: string } },
      { delay: number },
    ]
    expect(job.data.startFromStepId).toBe("text-1")
    expect(opts.delay).toBe(HOLD_MS)
  })

  test("a node ending in typing delays the next node's job", async () => {
    await run([typingStep], true)

    const [, job, opts] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
      { delay: number },
    ]
    expect(job.data.nodeId).toBe("node-2")
    expect(opts.delay).toBe(HOLD_MS)
  })

  test("a node ending in typing releases the pending continuation after the wait", async () => {
    const thenSendFlow = {
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      flowId: "flow-1",
      nodeId: "node-9",
    }

    await run([typingStep], false, { thenSendFlow })

    const [, job, opts] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
      { delay: number },
    ]
    expect(job.data.nodeId).toBe("node-9")
    expect(opts.delay).toBe(HOLD_MS)
  })
})

describe("runStepsAndQuickReplies — SMS node in a non-SMS run", () => {
  const smsNode = (steps: BaseStepSchema[]) => ({
    beforeStep: {
      id: "choose-1",
      stepType: "chooseChannel",
      channel: "sms",
    } as unknown as BaseStepSchema,
    steps,
  })
  const sendText = {
    id: "s1",
    stepType: "sendText",
    text: "Hello over SMS",
  } as unknown as BaseStepSchema
  const sentJobs = () =>
    (
      chatQueueAdd.mock.calls as unknown as [
        string,
        {
          data: {
            contactInboxId: string
            smsDirect?: { inboxId: string; to: string }
          }
        },
      ][]
    ).map(([, job]) => job.data)

  beforeEach(() => {
    chatQueueAdd.mockClear()
    integrationQueueAdd.mockClear()
    resolveSmsDeliveryTarget.mockReset()
  })

  test("sends through the contact's own SMS contact inbox when it has one", async () => {
    resolveSmsDeliveryTarget.mockResolvedValue({
      kind: "contactInbox",
      contactInbox: { id: "ci-sms", contactId: "contact-1", channel: "sms" },
    })

    await runStepsAndQuickReplies({
      ...makeBaseProps(),
      details: smsNode([sendText]),
    })

    expect(resolveSmsDeliveryTarget).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "contact-1",
    })
    expect(sentJobs()).toEqual([
      expect.objectContaining({ contactInboxId: "ci-sms" }),
    ])
    expect(sentJobs()[0]?.smsDirect).toBeUndefined()
  })

  test("texts the phone directly and keeps the run's contact inbox", async () => {
    resolveSmsDeliveryTarget.mockResolvedValue({
      kind: "direct",
      inboxId: "inbox-sms",
      to: "+18777804236",
    })

    await runStepsAndQuickReplies({
      ...makeBaseProps(),
      details: smsNode([sendText]),
    })

    expect(sentJobs()).toEqual([
      expect.objectContaining({
        contactInboxId: "ci-1",
        smsDirect: { inboxId: "inbox-sms", to: "+18777804236" },
      }),
    ])
  })

  test("skips a non-text step that would have to go direct", async () => {
    resolveSmsDeliveryTarget.mockResolvedValue({
      kind: "direct",
      inboxId: "inbox-sms",
      to: "+18777804236",
    })

    await runStepsAndQuickReplies({
      ...makeBaseProps(),
      details: smsNode([
        {
          id: "s2",
          stepType: "sendImage",
          url: "x",
        } as unknown as BaseStepSchema,
      ]),
    })

    expect(chatQueueAdd).not.toHaveBeenCalled()
  })

  test("skips the step instead of sending it on the run's channel", async () => {
    resolveSmsDeliveryTarget.mockResolvedValue(undefined)

    await runStepsAndQuickReplies({
      ...makeBaseProps(),
      details: smsNode([sendText]),
    })

    expect(chatQueueAdd).not.toHaveBeenCalled()
  })

  test("an omnichannel node keeps the run's contact inbox", async () => {
    await runStepsAndQuickReplies({
      ...makeBaseProps(),
      details: {
        beforeStep: {
          id: "choose-1",
          stepType: "chooseChannel",
          channel: "omnichannel",
        } as unknown as BaseStepSchema,
        steps: [sendText],
      },
    })

    expect(resolveSmsDeliveryTarget).not.toHaveBeenCalled()
    expect(sentJobs()).toEqual([
      expect.objectContaining({ contactInboxId: "ci-1" }),
    ])
  })
})

describe("runStepsAndQuickReplies — contact activity recording", () => {
  beforeEach(() => {
    recordContactActivity.mockReset()
    recordContactActivity.mockResolvedValue(true)
    integrationQueueAdd.mockClear()
  })

  test("records the flow and the entered node on node entry", async () => {
    const props = {
      ...makeBaseProps(makeFlowVersion(), "node-1"),
      details: { steps: [] },
    }

    await runStepsAndQuickReplies(props)

    expect(recordContactActivity).toHaveBeenCalledTimes(1)
    const [input] = recordContactActivity.mock.calls[0] as unknown as [
      {
        entries: Record<string, unknown>[]
        workspaceId: string
      },
    ]
    expect(input.workspaceId).toBe("ws-1")
    expect(input.entries).toEqual([
      expect.objectContaining({
        activityType: "flowExecuted",
        contactId: "contact-1",
        referenceId: "flow-1",
        referenceType: "flow",
      }),
      expect.objectContaining({
        activityType: "flowNodeExecuted",
        contactId: "contact-1",
        parentReferenceId: "flow-1",
        referenceId: "node-1",
        referenceType: "flowNode",
      }),
    ])
  })

  test("does not record a mid-node re-dispatch", async () => {
    await runStepsAndQuickReplies({
      ...makeBaseProps(),
      details: { steps: [makeStep()] },
      startFromStepId: "step-1",
    })

    expect(recordContactActivity).not.toHaveBeenCalled()
  })

  test("records the owning node when a button target is entered", async () => {
    await runStepsAndQuickReplies({
      ...makeBaseProps(makeFlowVersion(), "node-9"),
      details: { steps: [] },
      targetType: "button",
      targetId: "btn-1",
    })

    const [input] = recordContactActivity.mock.calls[0] as unknown as [
      { entries: { referenceId: string; referenceType: string }[] },
    ]
    expect(input.entries.map((entry) => entry.referenceId)).toEqual([
      "flow-1",
      "node-9",
    ])
  })

  test("fails before any step or next node runs when recording fails", async () => {
    recordContactActivity.mockRejectedValue(new Error("db down"))
    const nextNode: FlowNode = {
      id: "node-2",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: { name: "Next", isStartNode: false, details: { steps: [] } },
    }
    const flowVersion = makeFlowVersion(
      [nextNode],
      [
        {
          id: "e1",
          source: "node-1",
          sourceHandle: "node-1",
          target: "node-2",
          targetHandle: "input",
        },
      ],
    )

    await expect(
      runStepsAndQuickReplies({
        ...makeBaseProps(flowVersion),
        details: { steps: [] },
        triggerNextNode: true,
      }),
    ).rejects.toThrow("db down")
    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("does not record a node stopped by the loop guard", async () => {
    await runStepsAndQuickReplies({
      ...makeBaseProps(),
      details: { steps: [] },
      nodeVisits: { "node-1": 1000 },
    })

    expect(recordContactActivity).not.toHaveBeenCalled()
  })
})

describe("runStepsAndQuickReplies — message-driven flag continuation", () => {
  beforeEach(() => integrationQueueAdd.mockClear())

  test.each([
    [true, true],
    [undefined, undefined],
  ])("the next-node continuation forwards startedByContactMessage=%s", async (flag, expected) => {
    const nextNode: FlowNode = {
      id: "node-2",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: { name: "Next", isStartNode: false, details: { steps: [] } },
    }
    const edges: EdgeSchema[] = [
      {
        id: "e1",
        source: "node-1",
        sourceHandle: "node-1",
        target: "node-2",
        targetHandle: "input",
      },
    ]
    await runStepsAndQuickReplies({
      ...makeBaseProps(makeFlowVersion([nextNode], edges)),
      details: { steps: [] },
      triggerNextNode: true,
      ...(flag === undefined ? {} : { startedByContactMessage: flag }),
    })

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { startedByContactMessage?: boolean } },
    ]
    expect(job.data.startedByContactMessage).toBe(expected)
  })
})

describe("runStepsAndQuickReplies — button action vs. leftover edge", () => {
  beforeEach(() => {
    integrationQueueAdd.mockClear()
    chatQueueAdd.mockClear()
  })

  /** node-2 is wired to `btn-1`'s handle, as a since-changed config left it. */
  function makeFlowWithEdgeFromButton() {
    const targetNode: FlowNode = {
      id: "node-2",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: {
        name: "Edge target",
        isStartNode: false,
        details: { steps: [] },
      },
    }
    const edge: EdgeSchema = {
      id: "e1",
      source: "node-1",
      sourceHandle: "btn-1",
      target: "node-2",
      targetHandle: "input",
    }
    return makeFlowVersion([targetNode], [edge])
  }

  function makeButtonProps(button: ButtonStepProps) {
    return {
      ...makeBaseProps(makeFlowWithEdgeFromButton()),
      details: button,
      targetType: "button" as const,
      targetId: button.id,
      triggerNextNode: true,
    }
  }

  test("a startExternalFlow button ignores a stale edge left over from a previous startAnotherNode config", async () => {
    await runStepsAndQuickReplies(
      makeButtonProps({
        id: "btn-1",
        label: "Button #1",
        buttonType: "startExternalFlow",
        beforeStep: {
          id: "before-1",
          stepType: "startExternalFlow",
          flowId: "external-flow-1",
        },
        steps: [],
      } as unknown as ButtonStepProps),
    )

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { flowId: string; nodeId?: string } },
    ]
    expect(job.data.flowId).toBe("external-flow-1")
    expect(job.data.nodeId).toBeUndefined()
  })

  test("an openWebsite button does not fire the node a stale edge still points at", async () => {
    await runStepsAndQuickReplies(
      makeButtonProps({
        id: "btn-1",
        label: "Button #2",
        buttonType: "openWebsite",
        beforeStep: {
          id: "before-1",
          stepType: "openWebsite",
          url: "https://example.com",
          browserSize: 100,
        },
        steps: [],
      } as unknown as ButtonStepProps),
    )

    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("a callPhoneNumber button replies with its number and does not fire the node a stale edge still points at", async () => {
    await runStepsAndQuickReplies(
      makeButtonProps({
        id: "btn-1",
        label: "Call us",
        buttonType: "callPhoneNumber",
        beforeStep: {
          id: "before-1",
          stepType: "callPhoneNumber",
          phoneNumber: "+14155552671",
        },
        steps: [],
      } as unknown as ButtonStepProps),
    )

    expect(integrationQueueAdd).not.toHaveBeenCalled()

    // The tap on a channel that cannot dial replies with the number, once.
    expect(chatQueueAdd).toHaveBeenCalledOnce()
    const [, job] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { step: { stepType: string; text: string } } },
    ]
    expect(job.data.step).toMatchObject({
      stepType: "sendText",
      text: "+14155552671",
    })
  })

  // --- preserved behavior: these buttons legitimately route by edge ---

  test("an openMiniApp button advances along its edge once the Mini App is submitted", async () => {
    await runStepsAndQuickReplies(
      makeButtonProps({
        id: "btn-1",
        label: "Open form",
        buttonType: "openMiniApp",
        beforeStep: {
          id: "before-1",
          stepType: "openMiniApp",
          miniAppId: "42",
        },
        steps: [],
      } as unknown as ButtonStepProps),
    )

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
    ]
    expect(job.data.nodeId).toBe("node-2")
  })

  test("a startAnotherNode button still advances to its connected node", async () => {
    await runStepsAndQuickReplies(
      makeButtonProps({
        id: "btn-1",
        label: "Go",
        buttonType: "startAnotherNode",
        beforeStep: {
          id: "before-1",
          stepType: "startAnotherNode",
          nodeId: "node-2",
          viewOnly: true,
        },
        steps: [],
      } as unknown as ButtonStepProps),
    )

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
    ]
    expect(job.data.nodeId).toBe("node-2")
  })

  /**
   * The one case where `buttonType` and `beforeStep.stepType` disagree:
   * `sendMessage` and `performAction` buttons own a node, and they record that
   * jump as a `startAnotherNode` beforeStep. Gating on `buttonType` instead would
   * silently strand both.
   */
  test.each([
    ["performAction"],
    ["sendMessage"],
  ])("a %s button still advances to the node it owns", async (buttonType) => {
    await runStepsAndQuickReplies(
      makeButtonProps({
        id: "btn-1",
        label: "Run",
        buttonType,
        beforeStep: {
          id: "before-1",
          stepType: "startAnotherNode",
          nodeId: "node-2",
          viewOnly: true,
        },
        steps: [],
      } as unknown as ButtonStepProps),
    )

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
    ]
    expect(job.data.nodeId).toBe("node-2")
  })

  test("a button with no action of its own still advances by edge", async () => {
    await runStepsAndQuickReplies(
      makeButtonProps(makeQuickReply("btn-1", "Yes")),
    )

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
    ]
    expect(job.data.nodeId).toBe("node-2")
  })
})

describe("runStepsAndQuickReplies — a step that branches and also continues (Get User Data)", () => {
  const continueNode: FlowNode = {
    id: "continue-node",
    position: { x: 0, y: 0 },
    measured: { width: 100, height: 100 },
    data: { name: "Continue", isStartNode: false, details: { steps: [] } },
  }
  const states = [
    { id: "state-ok", stateType: "success" },
    { id: "state-skip", stateType: "skip" },
  ] as BaseStepSchema["states"]

  type QueuedSendFlow = {
    nodeId?: string
    startFromStepId?: string
    branchedNodeId?: string
    thenSendFlow?: QueuedSendFlow
  }

  function edge(sourceHandle: string, target: string): EdgeSchema {
    return {
      id: `e-${sourceHandle}`,
      source: "node-1",
      sourceHandle,
      target,
      targetHandle: "input",
    }
  }

  async function runGetUserData(props: {
    status: "success" | "skip" | "wait" | "retry" | "error"
    edges: EdgeSchema[]
    steps?: BaseStepSchema[]
    thenSendFlow?: QueuedSendFlow
  }) {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "getUserData").mockResolvedValue({
      status: props.status,
      result: undefined,
    })
    const step = { ...makeStep("getUserData", states), id: "step-1" }
    return await runStepsAndQuickReplies({
      ...makeBaseProps(makeFlowVersion([continueNode], props.edges)),
      details: { steps: props.steps ?? [step] },
      triggerNextNode: true,
      thenSendFlow: props.thenSendFlow,
    })
  }

  const queuedJobs = (): QueuedSendFlow[] =>
    integrationQueueAdd.mock.calls.map(
      ([, job]) => (job as { data: QueuedSendFlow }).data,
    )

  /** Node ids in the order they will run: each job, then its continuation. */
  const runOrder = (job: QueuedSendFlow | undefined): string[] =>
    job ? [job.nodeId ?? "", ...runOrder(job.thenSendFlow)] : []

  const targetNodes = () => queuedJobs().map((job) => job.nodeId)

  beforeEach(() => integrationQueueAdd.mockClear())

  test.each([
    ["success", "state-ok", "success-node"],
    ["skip", "state-skip", "skip-node"],
  ] as const)("%s queues its branch, with the node's Continue to run after it", async (status, stateId, branchNode) => {
    await runGetUserData({
      status,
      edges: [edge(stateId, branchNode), edge("node-1", "continue-node")],
    })

    // One job: the Continue is not raced against the branch.
    expect(targetNodes()).toEqual([branchNode])
    expect(runOrder(queuedJobs()[0])).toEqual([branchNode, "continue-node"])
  })

  test("a deferred branch keeps its dedup job id on a durable run", async () => {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "getUserData").mockResolvedValue({
      status: "skip",
      result: undefined,
    })

    await runStepsAndQuickReplies({
      ...makeBaseProps(
        makeFlowVersion(
          [continueNode],
          [edge("state-skip", "skip-node"), edge("node-1", "continue-node")],
        ),
      ),
      details: {
        steps: [{ ...makeStep("getUserData", states), id: "step-1" }],
      },
      triggerNextNode: true,
      flowExecutionKey: "parent-job-1:123",
    })

    const [, , options] = integrationQueueAdd.mock.calls[0] ?? []
    expect((options as { jobId?: string } | undefined)?.jobId).toEqual(
      expect.any(String),
    )
  })

  test("a Skip with no branch connected still continues, as before", async () => {
    await runGetUserData({
      status: "skip",
      edges: [edge("node-1", "continue-node")],
    })

    expect(targetNodes()).toEqual(["continue-node"])
    expect(queuedJobs()[0]?.thenSendFlow).toBeUndefined()
  })

  test("a branch with nothing after it runs only the branch", async () => {
    await runGetUserData({
      status: "success",
      edges: [edge("state-ok", "success-node")],
    })

    expect(targetNodes()).toEqual(["success-node"])
    expect(queuedJobs()[0]?.thenSendFlow).toBeUndefined()
  })

  test("a later step of the node runs after the branch", async () => {
    const step1 = { ...makeStep("getUserData", states), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }

    await runGetUserData({
      status: "skip",
      edges: [edge("state-skip", "skip-node")],
      steps: [step1, step2],
    })

    const [branch] = queuedJobs()
    expect(queuedJobs()).toHaveLength(1)
    expect(branch?.nodeId).toBe("skip-node")
    expect(branch?.thenSendFlow?.startFromStepId).toBe("step-2")
  })

  test.each([
    "wait",
    "retry",
  ] as const)("%s (still waiting for the contact) continues nothing", async (status) => {
    await runGetUserData({
      status,
      edges: [edge("node-1", "continue-node")],
    })

    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("a branch and Continue wired to the same node send that node once", async () => {
    await runGetUserData({
      status: "success",
      edges: [
        edge("state-ok", "continue-node"),
        edge("node-1", "continue-node"),
      ],
    })

    expect(targetNodes()).toEqual(["continue-node"])
    expect(queuedJobs()[0]?.thenSendFlow).toBeUndefined()
  })

  test("a branch and Continue to the same node send it once, even with a step between", async () => {
    const step1 = { ...makeStep("getUserData", states), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }

    await runGetUserData({
      status: "success",
      edges: [
        edge("state-ok", "continue-node"),
        edge("node-1", "continue-node"),
      ],
      steps: [step1, step2],
    })

    // The branch carries the next step, which remembers the branch target.
    const [branch] = queuedJobs()
    expect(branch?.nodeId).toBe("continue-node")
    expect(branch?.thenSendFlow).toMatchObject({
      startFromStepId: "step-2",
      branchedNodeId: "continue-node",
    })

    // That next step's run then reaches the Continue edge and skips the node.
    integrationQueueAdd.mockClear()
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "sendText").mockResolvedValue({
      status: "success",
      result: null,
    })
    await runStepsAndQuickReplies({
      ...makeBaseProps(
        makeFlowVersion([continueNode], [edge("node-1", "continue-node")]),
      ),
      details: { steps: [step1, step2] },
      startFromStepId: "step-2",
      branchedNodeId: "continue-node",
      triggerNextNode: true,
    })
    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("an error result (challenge could not be restored) does not branch and continues", async () => {
    await runGetUserData({
      status: "error",
      edges: [
        edge("state-ok", "success-node"),
        edge("node-1", "continue-node"),
      ],
    })

    expect(targetNodes()).toEqual(["continue-node"])
  })

  test("other branching steps still stop at their branch (unchanged)", async () => {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "autoAssignConversation").mockResolvedValue({
      status: "success",
      result: null,
    })
    const step = makeStep("autoAssignConversation", [
      { id: "state-ok", stateType: "success" },
    ] as BaseStepSchema["states"])

    await runStepsAndQuickReplies({
      ...makeBaseProps(
        makeFlowVersion(
          [continueNode],
          [edge("state-ok", "success-node"), edge("node-1", "continue-node")],
        ),
      ),
      details: { steps: [step] },
      triggerNextNode: true,
    })

    expect(targetNodes()).toEqual(["success-node"])
  })

  describe("a run that carries a continuation (thenSendFlow)", () => {
    const pending: QueuedSendFlow = { nodeId: "outer-continue" }

    test("is enqueued once the node's run stops waiting for the contact", async () => {
      await runGetUserData({
        status: "wait",
        edges: [edge("node-1", "continue-node")],
        thenSendFlow: pending,
      })

      expect(targetNodes()).toEqual(["outer-continue"])
    })

    test("is enqueued when the node has nothing after it", async () => {
      await runGetUserData({
        status: "success",
        edges: [],
        thenSendFlow: pending,
      })

      expect(targetNodes()).toEqual(["outer-continue"])
    })

    test("rides on the node's own next node, so it runs after that node", async () => {
      await runGetUserData({
        status: "success",
        edges: [edge("node-1", "continue-node")],
        thenSendFlow: pending,
      })

      expect(queuedJobs()).toHaveLength(1)
      expect(runOrder(queuedJobs()[0])).toEqual([
        "continue-node",
        "outer-continue",
      ])
    })

    test("nests behind a Get User Data branch and its Continue", async () => {
      await runGetUserData({
        status: "skip",
        edges: [
          edge("state-skip", "skip-node"),
          edge("node-1", "continue-node"),
        ],
        thenSendFlow: pending,
      })

      expect(queuedJobs()).toHaveLength(1)
      expect(runOrder(queuedJobs()[0])).toEqual([
        "skip-node",
        "continue-node",
        "outer-continue",
      ])
    })

    test("rides on a branch that ends the node's run", async () => {
      const { flowStepHandlers } = await import(
        "../src/integration/handlers/step"
      )
      mockSpy(flowStepHandlers, "autoAssignConversation").mockResolvedValue({
        status: "success",
        result: null,
      })
      const step = makeStep("autoAssignConversation", [
        { id: "state-ok", stateType: "success" },
      ] as BaseStepSchema["states"])

      await runStepsAndQuickReplies({
        ...makeBaseProps(
          makeFlowVersion([continueNode], [edge("state-ok", "success-node")]),
        ),
        details: { steps: [step] },
        triggerNextNode: true,
        thenSendFlow: pending,
      })

      expect(queuedJobs()).toHaveLength(1)
      expect(runOrder(queuedJobs()[0])).toEqual([
        "success-node",
        "outer-continue",
      ])
    })

    test("is forwarded to the node's next step instead of being run early", async () => {
      const step1 = { ...makeStep("sendText"), id: "step-1" }
      const step2 = { ...makeStep("sendText"), id: "step-2" }
      const { flowStepHandlers } = await import(
        "../src/integration/handlers/step"
      )
      mockSpy(flowStepHandlers, "sendText").mockResolvedValue({
        status: "success",
        result: null,
      })

      await runStepsAndQuickReplies({
        ...makeBaseProps(makeFlowVersion([continueNode], [])),
        details: { steps: [step1, step2] },
        triggerNextNode: true,
        thenSendFlow: pending,
      })

      const [next] = queuedJobs()
      expect(queuedJobs()).toHaveLength(1)
      expect(next?.startFromStepId).toBe("step-2")
      expect(next?.thenSendFlow).toEqual(pending)
    })

    test("is released once when the node's start step no longer exists", async () => {
      await runStepsAndQuickReplies({
        ...makeBaseProps(makeFlowVersion([continueNode], [])),
        details: { steps: [{ ...makeStep("sendText"), id: "step-1" }] },
        startFromStepId: "deleted-step",
        triggerNextNode: true,
        thenSendFlow: pending,
      })

      expect(targetNodes()).toEqual(["outer-continue"])
    })

    test("is released once when the loop guard stops the node", async () => {
      await runStepsAndQuickReplies({
        ...makeBaseProps(makeFlowVersion([continueNode], [])),
        details: { steps: [{ ...makeStep("sendText"), id: "step-1" }] },
        nodeVisits: { "node-1": 99 },
        triggerNextNode: true,
        thenSendFlow: pending,
      })

      expect(targetNodes()).toEqual(["outer-continue"])
    })

    test("with triggerNextNode off, the branch carries only the pending continuation", async () => {
      const { flowStepHandlers } = await import(
        "../src/integration/handlers/step"
      )
      mockSpy(flowStepHandlers, "getUserData").mockResolvedValue({
        status: "skip",
        result: undefined,
      })

      await runStepsAndQuickReplies({
        ...makeBaseProps(
          makeFlowVersion(
            [continueNode],
            [edge("state-skip", "skip-node"), edge("node-1", "continue-node")],
          ),
        ),
        details: {
          steps: [{ ...makeStep("getUserData", states), id: "step-1" }],
        },
        triggerNextNode: false,
        thenSendFlow: pending,
      })

      expect(queuedJobs()).toHaveLength(1)
      expect(runOrder(queuedJobs()[0])).toEqual(["skip-node", "outer-continue"])
    })
  })
})

describe("runStepsAndQuickReplies — per-step re-dispatch", () => {
  beforeEach(() => {
    chatQueueAdd.mockClear()
    integrationQueueAdd.mockClear()
  })

  test("runs only the first step and enqueues a sendFlow job for the next step", async () => {
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
      triggerNextNode: false,
    }

    await runStepsAndQuickReplies(props)

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [action, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { startFromStepId: string; nodeId: string } },
    ]
    expect(action).toBe("sendFlow")
    expect(job.data.startFromStepId).toBe("step-2")
    expect(job.data.nodeId).toBe("node-1")
  })

  test("hands the parent's execution key to the next step so a retried parent cannot fork it", async () => {
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }

    await runStepsAndQuickReplies({
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
      triggerNextNode: false,
      flowExecutionKey: "job-parent-1",
    })

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { flowExecutionKey?: string } },
    ]
    expect(job.data.flowExecutionKey).toBe("job-parent-1")
  })

  test("preserves bulk outbound state for the next step in an initial broadcast flow", async () => {
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
      isBulkBroadcast: true,
      triggerNextNode: false,
    }

    await runStepsAndQuickReplies(props)

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { isBulkBroadcast?: boolean } },
    ]
    expect(job.data.isBulkBroadcast).toBe(true)
  })

  test("runs beforeStep on initial entry (startFromStepId undefined)", async () => {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    const assignSpy = mockSpy(
      flowStepHandlers,
      "autoAssignConversation",
    ).mockResolvedValue({ status: "success", result: null })
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const props = {
      ...makeBaseProps(),
      details: {
        beforeStep: {
          id: "before-1",
          stepType: "autoAssignConversation",
          states: [],
        } as BaseStepSchema,
        steps: [step1],
      },
      triggerNextNode: false,
    }

    await runStepsAndQuickReplies(props)

    expect(assignSpy).toHaveBeenCalledOnce()
  })

  test("skips beforeStep and resumes at the step whose id matches startFromStepId", async () => {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    const assignSpy = mockSpy(
      flowStepHandlers,
      "autoAssignConversation",
    ).mockResolvedValue({ status: "success", result: null })
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const props = {
      ...makeBaseProps(),
      details: {
        beforeStep: {
          id: "before-1",
          stepType: "autoAssignConversation",
          states: [],
        } as BaseStepSchema,
        steps: [step1, step2],
      },
      startFromStepId: "step-1",
      triggerNextNode: false,
    }

    await runStepsAndQuickReplies(props)

    // autoAssignConversation is used for beforeStep only; it must NOT be called when resuming
    expect(assignSpy).not.toHaveBeenCalled()
    // step1 ran; step2 is re-dispatched
    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { startFromStepId: string } },
    ]
    expect(job.data.startFromStepId).toBe("step-2")
  })

  test("does not enqueue a next-step job when the current step returns wait", async () => {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "wait").mockResolvedValue({
      status: "wait",
      result: null,
    })
    const step1 = { ...makeStep("wait"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
    }

    const result = await runStepsAndQuickReplies(props)

    expect(result?.status).toBe("wait")
    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("does not enqueue a next-step job when the current step returns retry", async () => {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "getUserData").mockResolvedValue({
      status: "retry",
      result: null,
    })
    const step1 = { ...makeStep("getUserData"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
    }

    const result = await runStepsAndQuickReplies(props)

    expect(result?.status).toBe("retry")
    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("attaches quick replies to the current carrier step without synthesizing sendQuickReply", async () => {
    const quickReplies = [makeQuickReply()]
    const step1 = { ...makeStep("sendText"), id: "step-1", text: "Choose" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1], quickReplies },
      triggerNextNode: false,
    }

    await runStepsAndQuickReplies(props)

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    const [, job] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      {
        data: { step: { stepType: string }; quickReplies?: ButtonStepProps[] }
      },
    ]
    expect(job.data.step.stepType).toBe("sendText")
    expect(job.data.quickReplies).toEqual(quickReplies)
  })

  test("uses the active channel when selecting the quick reply carrier", async () => {
    const quickReplies = [makeQuickReply()]
    const textStep = {
      ...makeStep("sendText"),
      id: "step-1",
      text: "Choose",
      buttons: [],
    }
    const imageStep = {
      ...makeStep("sendImage"),
      id: "step-2",
      url: "https://example.com/image.png",
      buttons: [],
    }
    const props = {
      ...makeBaseProps(),
      contactInbox: {
        ...makeContactInbox(),
        channel: "tiktok",
      },
      details: { steps: [textStep, imageStep], quickReplies },
      triggerNextNode: false,
    }

    await runStepsAndQuickReplies(props)

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    const [, job] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { step: { id: string }; quickReplies?: ButtonStepProps[] } },
    ]
    expect(job.data.step.id).toBe("step-1")
    expect(job.data.quickReplies).toEqual(quickReplies)
    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, nextJob] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { startFromStepId: string } },
    ]
    expect(nextJob.data.startFromStepId).toBe("step-2")
  })

  test("attaches quick replies to an image carrier for whatsapp", async () => {
    const quickReplies = [makeQuickReply()]
    const imageStep = {
      ...makeStep("sendImage"),
      id: "step-1",
      url: "https://example.com/image.png",
      buttons: [],
    }
    const props = {
      ...makeBaseProps(),
      contactInbox: {
        ...makeContactInbox(),
        channel: "whatsapp",
      },
      details: { steps: [imageStep], quickReplies },
      triggerNextNode: false,
    }

    await runStepsAndQuickReplies(props)

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    const [, job] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { step: { id: string }; quickReplies?: ButtonStepProps[] } },
    ]
    expect(job.data.step.id).toBe("step-1")
    expect(job.data.quickReplies).toEqual(quickReplies)
  })

  test("attaches quick replies to a carousel carrier for whatsapp", async () => {
    const quickReplies = [makeQuickReply()]
    const carouselStep = {
      ...makeStep("sendCarousel"),
      id: "step-1",
      layout: "horizontal",
      cards: [
        {
          id: "card-1",
          stepType: "sendCard",
          title: "Card",
          subtitle: "",
          buttons: [],
        },
      ],
    }
    const props = {
      ...makeBaseProps(),
      contactInbox: {
        ...makeContactInbox(),
        channel: "whatsapp",
      },
      details: { steps: [carouselStep], quickReplies },
      triggerNextNode: false,
    }

    await runStepsAndQuickReplies(props)

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    const [, job] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { step: { id: string }; quickReplies?: ButtonStepProps[] } },
    ]
    expect(job.data.step.id).toBe("step-1")
    expect(job.data.quickReplies).toEqual(quickReplies)
  })

  test("warns and skips quick replies when the active channel has no carrier", async () => {
    const { logger } = await import("../src/lib/logger")
    const quickReplies = [makeQuickReply()]
    const imageOnlyStep = {
      ...makeStep("sendImage"),
      id: "step-1",
      url: "https://example.com/image.png",
      buttons: [],
    }
    const props = {
      ...makeBaseProps(),
      contactInbox: {
        ...makeContactInbox(),
        channel: "tiktok",
      },
      details: { steps: [imageOnlyStep], quickReplies },
      triggerNextNode: false,
    }

    await runStepsAndQuickReplies(props)

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    const [, job] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { quickReplies?: ButtonStepProps[] } },
    ]
    expect(job.data.quickReplies).toBeUndefined()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "tiktok",
        flowId: "flow-1",
        targetNodeId: "node-1",
      }),
      expect.stringContaining("no attachable carrier"),
    )
  })

  test("executes quickReplies and next-node dispatch on the final step", async () => {
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const nextNode: FlowNode = {
      id: "node-2",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: { name: "Next", isStartNode: false, details: { steps: [] } },
    }
    const edges: EdgeSchema[] = [
      {
        id: "e1",
        source: "node-1",
        sourceHandle: "node-1",
        target: "node-2",
        targetHandle: "input",
      },
    ]
    const flowVersion = makeFlowVersion([nextNode], edges)
    const props = {
      ...makeBaseProps(flowVersion),
      details: { steps: [step1], quickReplies: [] },
      triggerNextNode: true,
    }

    await runStepsAndQuickReplies(props)

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
    ]
    expect(job.data.nodeId).toBe("node-2")
  })

  test("does not enqueue a next-step job when the step branched via a matching state", async () => {
    const stateId = "state-ok"
    const step1 = {
      ...makeStep("autoAssignConversation", [
        { id: stateId, stateType: "success" },
      ]),
      id: "step-1",
    }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const flowVersion = makeFlowVersion(
      [],
      [
        {
          id: "e1",
          source: "n1",
          sourceHandle: stateId,
          target: "branched-node",
          targetHandle: "input",
        },
      ],
    )

    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "autoAssignConversation").mockResolvedValue({
      status: "success",
      result: null,
    })

    const props = {
      ...makeBaseProps(flowVersion),
      details: { steps: [step1, step2] },
      triggerNextNode: false,
    }

    await runStepsAndQuickReplies(props)

    // Only the branched-node job was enqueued; no next-step re-dispatch
    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
    ]
    expect(job.data.nodeId).toBe("branched-node")
  })

  test("propagates flowVersionId only when useLatestFlowVersion is false in re-dispatched job", async () => {
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const baseProps = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
      triggerNextNode: false,
    }

    await runStepsAndQuickReplies({ ...baseProps, useLatestFlowVersion: false })
    const [, job1] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { flowVersionId?: string } },
    ]
    expect(job1.data.flowVersionId).toBe("fv-1")

    integrationQueueAdd.mockClear()

    await runStepsAndQuickReplies({ ...baseProps, useLatestFlowVersion: true })
    const [, job2] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { flowVersionId?: string } },
    ]
    expect(job2.data.flowVersionId).toBeUndefined()
  })

  test("propagates metadata, trackingContext, and targetNodeId on the re-dispatched job", async () => {
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const metadata = { type: "broadcast" } as never
    const trackingContext = { sessionId: "sess-1" } as never
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
      triggerNextNode: false,
      metadata,
      trackingContext,
      targetNodeId: "node-1",
      sendFrom: "inbox" as const,
    }

    await runStepsAndQuickReplies(props)

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      {
        data: {
          metadata: unknown
          nodeId: string
          sendFrom?: string
          trackingContext: unknown
        }
      },
    ]
    expect(job.data.metadata).toBe(metadata)
    expect(job.data.trackingContext).toBe(trackingContext)
    expect(job.data.nodeId).toBe("node-1")
    expect(job.data.sendFrom).toBe("inbox")
  })

  test("carries the inbox sender on the re-dispatched job for the remaining steps", async () => {
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
      triggerNextNode: false,
      targetNodeId: "node-1",
      sendFrom: "inbox" as const,
      sentByUserId: "user-1",
    }

    await runStepsAndQuickReplies(props)

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { sentByUserId?: string } },
    ]
    expect(job.data.sentByUserId).toBe("user-1")
  })

  test("logs a warning and returns early when startFromStepId is set but no matching step exists", async () => {
    const { logger } = await import("../src/lib/logger")
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1] },
      startFromStepId: "nonexistent-id",
    }

    await runStepsAndQuickReplies(props)

    expect(logger.warn).toHaveBeenCalledOnce()
    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("node with beforeStep only (no steps) still runs beforeStep and dispatches next node", async () => {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    const assignSpy = mockSpy(
      flowStepHandlers,
      "autoAssignConversation",
    ).mockResolvedValue({ status: "success", result: null })
    const nextNode: FlowNode = {
      id: "node-2",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: { name: "Next", isStartNode: false, details: { steps: [] } },
    }
    const edges: EdgeSchema[] = [
      {
        id: "e1",
        source: "node-1",
        sourceHandle: "node-1",
        target: "node-2",
        targetHandle: "input",
      },
    ]
    const flowVersion = makeFlowVersion([nextNode], edges)
    const props = {
      ...makeBaseProps(flowVersion),
      details: {
        beforeStep: {
          id: "before-1",
          stepType: "autoAssignConversation",
          states: [],
        } as BaseStepSchema,
      },
      triggerNextNode: true,
    }

    await runStepsAndQuickReplies(props)

    expect(assignSpy).toHaveBeenCalledOnce()
    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string } },
    ]
    expect(job.data.nodeId).toBe("node-2")
  })
})

describe("runStepsAndQuickReplies — commentAnchor propagation", () => {
  beforeEach(() => {
    integrationQueueAdd.mockClear()
    chatQueueAdd.mockClear()
  })

  const commentAnchor = {
    commentId: "comment-1",
    replyChannel: "private" as const,
  }

  // A claimed private anchor keeps travelling marked `spent` instead of being
  // dropped: the channel handler needs it to tell a comment-triggered follow-up
  // (which Meta only delivers inside the contact's own 24h window) apart from a
  // plain flow message.
  const spentAnchor = { ...commentAnchor, spent: true }

  test("forwards commentAnchor into the first message-producing step, then marks it spent for the next-step re-dispatch", async () => {
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
      triggerNextNode: false,
      commentAnchor,
    }

    await runStepsAndQuickReplies(props)

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    const [, chatJob] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { commentAnchor?: typeof commentAnchor } },
    ]
    expect(chatJob.data.commentAnchor).toEqual(commentAnchor)

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, nextJob] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { commentAnchor?: typeof spentAnchor } },
    ]
    expect(nextJob.data.commentAnchor).toEqual(spentAnchor)
  })

  test("forwards commentAnchor through a non-message step to the next-step re-dispatch", async () => {
    const step1 = { ...makeStep("landingPage"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
      triggerNextNode: false,
      commentAnchor,
    }

    await runStepsAndQuickReplies(props)

    expect(chatQueueAdd).not.toHaveBeenCalled()
    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, nextJob] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      {
        data: { startFromStepId: string; commentAnchor?: typeof commentAnchor }
      },
    ]
    expect(nextJob.data.startFromStepId).toBe("step-2")
    expect(nextJob.data.commentAnchor).toEqual(commentAnchor)
  })

  test("consumes commentAnchor when resuming at the message step via startFromStepId", async () => {
    const step1 = { ...makeStep("landingPage"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
      startFromStepId: "step-2",
      triggerNextNode: false,
      commentAnchor,
    }

    await runStepsAndQuickReplies(props)

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    const [, chatJob] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { commentAnchor?: typeof commentAnchor } },
    ]
    expect(chatJob.data.commentAnchor).toEqual(commentAnchor)
    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("marks the anchor spent on the next-node dispatch once a message step claimed it", async () => {
    const nextNode: FlowNode = {
      id: "node-2",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: { name: "Next", isStartNode: false, details: { steps: [] } },
    }
    const edges: EdgeSchema[] = [
      {
        id: "e1",
        source: "node-1",
        sourceHandle: "node-1",
        target: "node-2",
        targetHandle: "input",
      },
    ]
    const flowVersion = makeFlowVersion([nextNode], edges)
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const props = {
      ...makeBaseProps(flowVersion),
      details: { steps: [step1] },
      triggerNextNode: true,
      commentAnchor,
    }

    await runStepsAndQuickReplies(props)

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    const [, chatJob] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { commentAnchor?: typeof commentAnchor } },
    ]
    expect(chatJob.data.commentAnchor).toEqual(commentAnchor)

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, nextNodeJob] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string; commentAnchor?: typeof spentAnchor } },
    ]
    expect(nextNodeJob.data.nodeId).toBe("node-2")
    expect(nextNodeJob.data.commentAnchor).toEqual(spentAnchor)
  })

  test("forwards commentAnchor to the next-node dispatch when no step consumed it", async () => {
    const nextNode: FlowNode = {
      id: "node-2",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: { name: "Next", isStartNode: false, details: { steps: [] } },
    }
    const edges: EdgeSchema[] = [
      {
        id: "e1",
        source: "node-1",
        sourceHandle: "node-1",
        target: "node-2",
        targetHandle: "input",
      },
    ]
    const flowVersion = makeFlowVersion([nextNode], edges)
    const step1 = { ...makeStep("landingPage"), id: "step-1" }
    const props = {
      ...makeBaseProps(flowVersion),
      details: { steps: [step1] },
      triggerNextNode: true,
      commentAnchor,
    }

    await runStepsAndQuickReplies(props)

    expect(chatQueueAdd).not.toHaveBeenCalled()
    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, nextNodeJob] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string; commentAnchor?: typeof commentAnchor } },
    ]
    expect(nextNodeJob.data.nodeId).toBe("node-2")
    expect(nextNodeJob.data.commentAnchor).toEqual(commentAnchor)
  })

  test("branch routing (step states) carries the anchor marked spent once the branching step claimed it", async () => {
    const stateId = "state-success"
    const step = {
      ...makeStep("sendText", [{ id: stateId, stateType: "success" as const }]),
      id: "step-1",
    }
    const flowVersion = makeFlowVersion(
      [],
      [
        {
          id: "e1",
          source: "n1",
          sourceHandle: stateId,
          target: "node-next",
          targetHandle: "input",
        },
      ],
    )
    const props = {
      ...makeBaseProps(flowVersion),
      steps: [step],
      commentAnchor,
    }

    await executeMultipleSteps(props)

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    const [, chatJob] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { commentAnchor?: typeof commentAnchor } },
    ]
    expect(chatJob.data.commentAnchor).toEqual(commentAnchor)

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, branchJob] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string; commentAnchor?: typeof spentAnchor } },
    ]
    expect(branchJob.data.nodeId).toBe("node-next")
    expect(branchJob.data.commentAnchor).toEqual(spentAnchor)
  })

  const publicAnchor = {
    commentId: "comment-1",
    replyChannel: "public" as const,
  }

  // A Condition dispatches its matched branch itself, so it must receive the
  // anchor to carry it on. Without it a public-reply flow starting with a
  // Condition sent its reply as a plain DM, refused and never recorded. The
  // branch it dispatched owns a private anchor, so the rest of this run
  // continues with it spent; a public one is never claimed.
  test.each([
    ["public", publicAnchor, publicAnchor],
    ["private", commentAnchor, spentAnchor],
  ])("hands the %s anchor to a routing step", async (_label, anchor, after) => {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    const conditionSpy = mockSpy(
      flowStepHandlers,
      "condition",
    ).mockResolvedValue(undefined)
    const sendSpy = mockSpy(flowStepHandlers, "sendText").mockResolvedValue(
      undefined,
    )
    const conditionStep = { ...makeStep("condition"), id: "step-1" }
    const sendStep = { ...makeStep("sendText"), id: "step-2" }

    await executeMultipleSteps({
      ...makeBaseProps(),
      steps: [conditionStep, sendStep],
      commentAnchor: anchor,
    })

    expect(conditionSpy).toHaveBeenCalledWith(
      expect.objectContaining({ commentAnchor: anchor }),
    )
    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({ commentAnchor: after }),
    )
    conditionSpy.mockRestore()
    sendSpy.mockRestore()
  })

  // Start Another Flow also lets this run carry on through its Continue output.
  // Only one of the two runs may use the comment's single private reply.
  test("gives an unspent private anchor to the started flow only, and continues with it spent", async () => {
    const startStep = {
      ...makeStep("startExternalFlow"),
      id: "step-1",
      flowId: "flow-2",
    }
    const sendStep = { ...makeStep("sendText"), id: "step-2" }

    await executeMultipleSteps({
      ...makeBaseProps(),
      steps: [startStep, sendStep],
      commentAnchor,
    })

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, startedFlowJob] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { flowId: string; commentAnchor?: typeof commentAnchor } },
    ]
    expect(startedFlowJob.data.flowId).toBe("flow-2")
    expect(startedFlowJob.data.commentAnchor).toEqual(commentAnchor)

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    const [, chatJob] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { commentAnchor?: typeof spentAnchor } },
    ]
    expect(chatJob.data.commentAnchor).toEqual(spentAnchor)
  })

  // A step that hands nothing off must leave the private reply to the first
  // message after it.
  test("keeps a private anchor unspent across a step that hands nothing off", async () => {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    const tagSpy = mockSpy(flowStepHandlers, "addContactTag").mockResolvedValue(
      undefined,
    )
    const tagStep = { ...makeStep("addContactTag"), id: "step-1" }
    const sendStep = { ...makeStep("sendText"), id: "step-2" }

    await executeMultipleSteps({
      ...makeBaseProps(),
      steps: [tagStep, sendStep],
      commentAnchor,
    })

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    const [, chatJob] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { commentAnchor?: typeof commentAnchor } },
    ]
    expect(chatJob.data.commentAnchor).toEqual(commentAnchor)
    tagSpy.mockRestore()
  })
})

// `getUserData` sends its prompt through its own handler rather than
// `sendFlowMessage`, so it was left out of MESSAGE_PRODUCING_STEP_TYPES and
// handed `commentAnchor: undefined`. A question-first flow then never claimed
// the single comment_id-anchored DM Meta grants per comment, and a question
// after a `sendText` reached the channel with no anchor at all — so
// `assertCommentPrivateReplyFollowUpDeliverable` never ran and a closed window
// surfaced as a generic Send API rejection instead of a readable reason.
describe("executeMultipleSteps — getUserData claims the commentAnchor", () => {
  const commentAnchor = {
    commentId: "comment-1",
    replyChannel: "private" as const,
  }
  const spentAnchor = { ...commentAnchor, spent: true }

  async function spyOnGetUserData() {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    return mockSpy(flowStepHandlers, "getUserData").mockResolvedValue({
      status: "wait",
      result: null,
    })
  }

  test("hands the unspent private anchor to a getUserData step that sends first", async () => {
    const getUserDataSpy = await spyOnGetUserData()
    const props = {
      ...makeBaseProps(),
      steps: [makeStep("getUserData")],
      commentAnchor,
    }

    await executeMultipleSteps(props)

    expect(getUserDataSpy.mock.calls[0]?.[0].commentAnchor).toEqual(
      commentAnchor,
    )
  })

  // `getUserData` returns "wait", which ends this pass — the step after it runs
  // from a later job. The spent anchor rides out on the result so that job (and
  // the channel handler behind it) knows the one anchored DM is already gone.
  test("marks the anchor spent on the result, so the resumed run takes the window-gated path", async () => {
    await spyOnGetUserData()
    const props = {
      ...makeBaseProps(),
      steps: [makeStep("getUserData")],
      commentAnchor,
    }

    const result = await executeMultipleSteps(props)

    expect(result?.commentAnchor).toEqual(spentAnchor)
  })

  test("hands a spent anchor to a getUserData step that follows a sendText", async () => {
    const getUserDataSpy = await spyOnGetUserData()
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "sendText").mockResolvedValue(undefined)
    const props = {
      ...makeBaseProps(),
      steps: [
        { ...makeStep("sendText"), id: "step-1" },
        { ...makeStep("getUserData"), id: "step-2" },
      ],
      commentAnchor,
    }

    await executeMultipleSteps(props)

    expect(getUserDataSpy.mock.calls[0]?.[0].commentAnchor).toEqual(spentAnchor)
  })

  // A public anchor is never consumed, so the prompt posts as a comment reply —
  // which is what the contact's next comment resolves back to. Before this it
  // went out as a plain DM on the comment-anchored conversation, where nothing
  // could reach the contact.
  test("hands an unconsumed public anchor to getUserData", async () => {
    const getUserDataSpy = await spyOnGetUserData()
    const publicAnchor = {
      commentId: "comment-1",
      replyChannel: "public" as const,
    }
    const props = {
      ...makeBaseProps(),
      steps: [makeStep("getUserData")],
      commentAnchor: publicAnchor,
    }

    await executeMultipleSteps(props)

    expect(getUserDataSpy.mock.calls[0]?.[0].commentAnchor).toEqual(
      publicAnchor,
    )
  })

  test("leaves commentAnchor undefined when the run did not start from a comment", async () => {
    const getUserDataSpy = await spyOnGetUserData()
    const props = { ...makeBaseProps(), steps: [makeStep("getUserData")] }

    await executeMultipleSteps(props)

    expect(getUserDataSpy).toHaveBeenCalledOnce()
    expect(getUserDataSpy.mock.calls[0]?.[0].commentAnchor).toBeUndefined()
  })

  // The claim must not happen until the handler has run and not errored.
  // `getUserData` writes its challenge row before sending, so a DB failure
  // there returns "error" having sent nothing — and because the step declares
  // only [success, skip], an error does not branch and the loop continues. If
  // the anchor were claimed up front, the next step would be refused a private
  // reply that was never sent.
  test("does not claim the anchor when the step errored before sending", async () => {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "getUserData").mockResolvedValue({
      status: "error",
      result: null,
      errorMessage: "challenge write failed",
    })
    const sendTextSpy = mockSpy(flowStepHandlers, "sendText").mockResolvedValue(
      undefined,
    )
    const props = {
      ...makeBaseProps(),
      steps: [
        { ...makeStep("getUserData"), id: "step-1" },
        { ...makeStep("sendText"), id: "step-2" },
      ],
      commentAnchor,
    }

    await executeMultipleSteps(props)

    expect(sendTextSpy).toHaveBeenCalledOnce()
    expect(sendTextSpy.mock.calls[0]?.[0].commentAnchor).toEqual(commentAnchor)
  })

  test("still claims the anchor for a message step that succeeded", async () => {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "sendText").mockResolvedValue(undefined)
    const sendImageSpy = mockSpy(
      flowStepHandlers,
      "sendImage",
    ).mockResolvedValue(undefined)
    const props = {
      ...makeBaseProps(),
      steps: [
        { ...makeStep("sendText"), id: "step-1" },
        { ...makeStep("sendImage"), id: "step-2" },
      ],
      commentAnchor,
    }

    await executeMultipleSteps(props)

    expect(sendImageSpy.mock.calls[0]?.[0].commentAnchor).toEqual(spentAnchor)
  })
})

describe("runStepsAndQuickReplies — public commentAnchor is never consumed", () => {
  beforeEach(() => {
    integrationQueueAdd.mockClear()
    chatQueueAdd.mockClear()
  })

  const publicAnchor = {
    commentId: "comment-1",
    replyChannel: "public" as const,
  }

  // A public reply flow answers on the post for its whole run: unlike a private
  // anchor (one comment_id-anchored DM per comment), `POST /{comment-id}/replies`
  // takes repeated calls. Consuming it after the first step sent every later
  // step to a DM whose recipient is the comment-scoped `from.id` — undeliverable
  // and swallowed, so whichever step happened to be second silently vanished.
  test.each([
    ["sendText", "sendImage"],
    ["sendImage", "sendText"],
  ])("keeps a public commentAnchor for the next step's re-dispatch (%s then %s)", async (firstStepType, secondStepType) => {
    const step1 = { ...makeStep(firstStepType), id: "step-1" }
    const step2 = { ...makeStep(secondStepType), id: "step-2" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
      triggerNextNode: false,
      commentAnchor: publicAnchor,
    }

    await runStepsAndQuickReplies(props)

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    const [, chatJob] = chatQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { commentAnchor?: typeof publicAnchor } },
    ]
    expect(chatJob.data.commentAnchor).toEqual(publicAnchor)

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, nextJob] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      {
        data: {
          startFromStepId: string
          commentAnchor?: typeof publicAnchor
        }
      },
    ]
    expect(nextJob.data.startFromStepId).toBe("step-2")
    expect(nextJob.data.commentAnchor).toEqual(publicAnchor)
  })

  test("forwards a public commentAnchor to the next-node dispatch after a message step", async () => {
    const nextNode: FlowNode = {
      id: "node-2",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: { name: "Next", isStartNode: false, details: { steps: [] } },
    }
    const edges: EdgeSchema[] = [
      {
        id: "e1",
        source: "node-1",
        sourceHandle: "node-1",
        target: "node-2",
        targetHandle: "input",
      },
    ]
    const flowVersion = makeFlowVersion([nextNode], edges)
    const props = {
      ...makeBaseProps(flowVersion),
      details: { steps: [{ ...makeStep("sendText"), id: "step-1" }] },
      triggerNextNode: true,
      commentAnchor: publicAnchor,
    }

    await runStepsAndQuickReplies(props)

    expect(chatQueueAdd).toHaveBeenCalledOnce()
    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, nextNodeJob] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string; commentAnchor?: typeof publicAnchor } },
    ]
    expect(nextNodeJob.data.nodeId).toBe("node-2")
    expect(nextNodeJob.data.commentAnchor).toEqual(publicAnchor)
  })

  test("branch routing carries a public commentAnchor past the branching step", async () => {
    const stateId = "state-success"
    const step = {
      ...makeStep("sendText", [{ id: stateId, stateType: "success" as const }]),
      id: "step-1",
    }
    const flowVersion = makeFlowVersion(
      [],
      [
        {
          id: "e1",
          source: "n1",
          sourceHandle: stateId,
          target: "node-next",
          targetHandle: "input",
        },
      ],
    )
    const props = {
      ...makeBaseProps(flowVersion),
      steps: [step],
      commentAnchor: publicAnchor,
    }

    await executeMultipleSteps(props)

    expect(integrationQueueAdd).toHaveBeenCalledOnce()
    const [, branchJob] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string; commentAnchor?: typeof publicAnchor } },
    ]
    expect(branchJob.data.nodeId).toBe("node-next")
    expect(branchJob.data.commentAnchor).toEqual(publicAnchor)
  })
})

describe("runStepsAndQuickReplies — node execution loop guard", () => {
  beforeEach(() => {
    integrationQueueAdd.mockClear()
    chatQueueAdd.mockClear()
  })

  test("stops a node that already reached the execution limit", async () => {
    const { logger } = await import("../src/lib/logger")
    const step = { ...makeStep("sendText"), id: "step-1" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step] },
      nodeVisits: { "node-1": MAX_NODE_EXECUTIONS },
    }

    await runStepsAndQuickReplies(props)

    expect(integrationQueueAdd).not.toHaveBeenCalled()
    expect(chatQueueAdd).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeId: "node-1",
        count: MAX_NODE_EXECUTIONS + 1,
        maxNodeExecutions: MAX_NODE_EXECUTIONS,
        flowId: "flow-1",
        flowVersionId: "fv-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        nodeVisits: { "node-1": MAX_NODE_EXECUTIONS },
      }),
      "Flow node exceeded max executions in one run; stopping to prevent an infinite loop",
    )
  })

  test("increments and forwards nodeVisits on the next-step re-dispatch", async () => {
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
      triggerNextNode: false,
      nodeVisits: { "node-1": 1 },
    }

    await runStepsAndQuickReplies(props)

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeVisits: Record<string, number> } },
    ]
    expect(job.data.nodeVisits).toEqual({ "node-1": 2 })
  })

  test("propagates the incremented count across a startAnotherNode jump", async () => {
    const step = {
      id: "s1",
      stepType: "startAnotherNode",
      nodeId: "node-2",
    } as unknown as BaseStepSchema
    const props = {
      ...makeBaseProps(),
      details: { steps: [step] },
      nodeVisits: { "node-1": 1 },
    }

    await runStepsAndQuickReplies(props)

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string; nodeVisits: Record<string, number> } },
    ]
    expect(job.data.nodeId).toBe("node-2")
    expect(job.data.nodeVisits).toEqual({ "node-1": 2 })
  })

  test("propagates the incremented count across a splitTraffic jump, and forwards metadata (fix round 1, P0)", async () => {
    const step = {
      id: "split-1",
      stepType: "splitTraffic",
      cases: [{ value: 100 }],
    } as unknown as BaseStepSchema
    const flowVersion = makeFlowVersion(
      [],
      [
        {
          id: "edge-1",
          source: "node-1",
          sourceHandle: "node-1-case-0",
          target: "node-2",
          targetHandle: "input",
        },
      ],
    )
    const metadata = {
      type: "broadcast",
      broadcastId: "broadcast-1",
      contactInboxId: "ci-1",
    }
    const props = {
      ...makeBaseProps(flowVersion),
      details: { steps: [step] },
      triggerNextNode: false,
      nodeVisits: { "node-1": 1 },
      metadata,
    }

    await runStepsAndQuickReplies(props)

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      {
        data: {
          nodeId: string
          nodeVisits: Record<string, number>
          metadata: unknown
        }
      },
    ]
    expect(job.data.nodeId).toBe("node-2")
    expect(job.data.nodeVisits).toEqual({ "node-1": 2 })
    // Regression (fix round 1, P0): splitTraffic previously dropped
    // `metadata` entirely, so a broadcast flow crossing a Split Traffic step
    // lost its `broadcastId` attribution and the stop/resume guard in
    // `runFlowNode` never fired for the branch taken here.
    expect(job.data.metadata).toEqual(metadata)
  })

  test("seeds the count on the first entry", async () => {
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
      triggerNextNode: false,
    }

    await runStepsAndQuickReplies(props)

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeVisits: Record<string, number> } },
    ]
    expect(job.data.nodeVisits).toEqual({ "node-1": 1 })
  })

  test("does not cap a mid-node resume even above the limit", async () => {
    const step1 = { ...makeStep("sendText"), id: "step-1" }
    const step2 = { ...makeStep("sendText"), id: "step-2" }
    const props = {
      ...makeBaseProps(),
      details: { steps: [step1, step2] },
      startFromStepId: "step-2",
      nodeVisits: { "node-1": 5 },
    }

    await runStepsAndQuickReplies(props)

    expect(chatQueueAdd).toHaveBeenCalled()
  })

  test("forwards the incremented count to the next node via a default edge", async () => {
    const nextNode: FlowNode = {
      id: "node-2",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: { name: "Next", isStartNode: false, details: { steps: [] } },
    }
    const edges: EdgeSchema[] = [
      {
        id: "e1",
        source: "node-1",
        sourceHandle: "node-1",
        target: "node-2",
        targetHandle: "input",
      },
    ]
    const props = {
      ...makeBaseProps(makeFlowVersion([nextNode], edges)),
      details: { steps: [], quickReplies: [] },
      triggerNextNode: true,
      nodeVisits: { "node-1": 1 },
    }

    await runStepsAndQuickReplies(props)

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string; nodeVisits: Record<string, number> } },
    ]
    expect(job.data.nodeId).toBe("node-2")
    expect(job.data.nodeVisits).toEqual({ "node-1": 2 })
  })

  test("forwards the incremented count when routing via a success state", async () => {
    const stateId = "state-ok"
    const step1 = {
      ...makeStep("autoAssignConversation", [
        { id: stateId, stateType: "success" },
      ]),
      id: "step-1",
    }
    const flowVersion = makeFlowVersion(
      [],
      [
        {
          id: "e1",
          source: "n1",
          sourceHandle: stateId,
          target: "success-node",
          targetHandle: "input",
        },
      ],
    )
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    mockSpy(flowStepHandlers, "autoAssignConversation").mockResolvedValue({
      status: "success",
      result: null,
    })
    const props = {
      ...makeBaseProps(flowVersion),
      details: { steps: [step1] },
      triggerNextNode: false,
      nodeVisits: { "node-1": 1 },
    }

    await runStepsAndQuickReplies(props)

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { nodeId: string; nodeVisits: Record<string, number> } },
    ]
    expect(job.data.nodeId).toBe("success-node")
    expect(job.data.nodeVisits).toEqual({ "node-1": 2 })
  })

  test("propagates the count across a startExternalNode jump", async () => {
    const step = {
      id: "s1",
      stepType: "startExternalNode",
      flowId: "external-flow",
      nodeId: "external-node",
    } as unknown as BaseStepSchema
    const props = {
      ...makeBaseProps(),
      details: { steps: [step] },
      nodeVisits: { "node-1": 1 },
    }

    await runStepsAndQuickReplies(props)

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      {
        data: {
          flowId: string
          nodeId: string
          nodeVisits: Record<string, number>
        }
      },
    ]
    expect(job.data.flowId).toBe("external-flow")
    expect(job.data.nodeId).toBe("external-node")
    expect(job.data.nodeVisits).toEqual({ "node-1": 2 })
  })

  test("propagates the count across a startExternalFlow jump", async () => {
    const step = {
      id: "s1",
      stepType: "startExternalFlow",
      flowId: "external-flow",
    } as unknown as BaseStepSchema
    const props = {
      ...makeBaseProps(),
      details: { steps: [step] },
      nodeVisits: { "node-1": 1 },
    }

    await runStepsAndQuickReplies(props)

    const [, job] = integrationQueueAdd.mock.calls[0] as unknown as [
      string,
      { data: { flowId: string; nodeVisits: Record<string, number> } },
    ]
    expect(job.data.flowId).toBe("external-flow")
    expect(job.data.nodeVisits).toEqual({ "node-1": 2 })
  })
})

describe("flows on a review conversation", () => {
  const reviewConversation = {
    ...(makeConversation() as object),
    sourceId: "review:11640681410281472",
  }

  beforeEach(() => {
    integrationQueueAdd.mockClear()
    vi.mocked(logger.warn).mockClear()
    detectConversationAndContactInbox.mockReset()
    detectFlowVersion.mockReset()
    detectConversationAndContactInbox.mockResolvedValue({
      conversation: reviewConversation,
      contactInbox: makeContactInbox(),
    })
  })

  test("runFlowNode stops before resolving the flow version", async () => {
    await expect(
      runFlowNode({
        flowId: "flow-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
      }),
    ).resolves.toBeUndefined()

    expect(detectFlowVersion).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      { conversationId: "conv-1", handler: "runFlowNode" },
      "reviewFlowRefused",
    )
  })

  test("a button tap stops before it enqueues anything", async () => {
    await expect(
      runFlowPostback({
        conversationId: "conv-1",
        contactInboxId: "ci-1",
        action: "foreign-postback",
        ref: null,
      }),
    ).resolves.toBeUndefined()

    expect(integrationQueueAdd).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      { conversationId: "conv-1", handler: "runFlowAction" },
      "reviewFlowRefused",
    )
  })
})

describe("runFlowNode — stop/resume guard", () => {
  beforeEach(() => {
    findSendableBroadcast.mockReset()
    resolveSendAfterBroadcastStop.mockReset().mockResolvedValue(false)
    detectConversationAndContactInbox.mockReset()
    detectFlowVersion.mockReset()
  })

  // Mirrors what `process-broadcast-contacts.ts`'s enqueueBroadcastContact
  // sends for the INITIAL flow dispatch: `initialBroadcastDispatch: true` is
  // the ONE explicit marker the guard trusts (fix round 1 — replaces the old
  // nodeId/startFromStepId/targetId field-absence heuristic, which
  // misclassified startExternalFlow-shaped continuation jobs as "initial").
  const initialDispatchJobData: IntegrationJobRunFlowNode["data"] = {
    flowId: "flow-1",
    conversationId: "conv-1",
    contactInboxId: "ci-1",
    initialBroadcastDispatch: true,
    metadata: {
      type: "broadcast",
      broadcastId: "broadcast-1",
      contactInboxId: "ci-1",
    },
  }

  test("checks findSendableBroadcast before touching the conversation/flow when metadata carries a broadcastId", async () => {
    findSendableBroadcast.mockResolvedValue({ id: "broadcast-1" })
    const sentinel = new Error("sentinel: proceeded past guard")
    detectConversationAndContactInbox.mockRejectedValueOnce(sentinel)

    await expect(runFlowNode(initialDispatchJobData)).rejects.toBe(sentinel)

    expect(findSendableBroadcast).toHaveBeenCalledWith("broadcast-1")
    expect(detectConversationAndContactInbox).toHaveBeenCalledWith({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
    })
    expect(resolveSendAfterBroadcastStop).not.toHaveBeenCalled()
  })

  test("initialBroadcastDispatch: true — skips the flow and resets the recipient via contactInboxId", async () => {
    findSendableBroadcast.mockResolvedValue(null)

    const result = await runFlowNode(initialDispatchJobData)

    expect(result).toBeUndefined()
    expect(detectConversationAndContactInbox).not.toHaveBeenCalled()
    expect(detectFlowVersion).not.toHaveBeenCalled()
    expect(resolveSendAfterBroadcastStop).toHaveBeenCalledWith({
      broadcastId: "broadcast-1",
      contactKey: { contactInboxId: "ci-1" },
    })
  })

  test("initialBroadcastDispatch: true — a send of a run resumed since the read goes on with the flow", async () => {
    findSendableBroadcast.mockResolvedValue(null)
    resolveSendAfterBroadcastStop.mockResolvedValue(true)
    const sentinel = new Error("sentinel: proceeded past guard")
    detectConversationAndContactInbox.mockRejectedValueOnce(sentinel)

    await expect(runFlowNode(initialDispatchJobData)).rejects.toBe(sentinel)
  })

  test("continuation job (nodeId present, marker unset — e.g. splitTraffic/startAnotherNode/condition routing): skips WITHOUT resetting", async () => {
    findSendableBroadcast.mockResolvedValue(null)

    const result = await runFlowNode({
      ...initialDispatchJobData,
      initialBroadcastDispatch: undefined,
      nodeId: "node-2",
    })

    expect(result).toBeUndefined()
    expect(detectConversationAndContactInbox).not.toHaveBeenCalled()
    expect(resolveSendAfterBroadcastStop).not.toHaveBeenCalled()
  })

  test("regression (P1): startExternalFlow-shaped job — metadata present, no nodeId/startFromStepId/targetId, no marker (step.ts:297) — skips WITHOUT resetting", async () => {
    // Under the old field-absence heuristic this shape was indistinguishable
    // from the initial dispatch and got incorrectly reset, replaying the
    // flow head on Resume (duplicate delivery). The explicit marker fixes
    // this without needing to special-case startExternalFlow's job shape.
    findSendableBroadcast.mockResolvedValue(null)

    const result = await runFlowNode({
      flowId: "flow-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      metadata: {
        type: "broadcast",
        broadcastId: "broadcast-1",
        contactInboxId: "ci-1",
      },
    })

    expect(result).toBeUndefined()
    expect(detectConversationAndContactInbox).not.toHaveBeenCalled()
    expect(resolveSendAfterBroadcastStop).not.toHaveBeenCalled()
  })

  test("initialBroadcastDispatch: false is treated the same as absent — skips WITHOUT resetting", async () => {
    findSendableBroadcast.mockResolvedValue(null)

    const result = await runFlowNode({
      ...initialDispatchJobData,
      initialBroadcastDispatch: false,
    })

    expect(result).toBeUndefined()
    expect(resolveSendAfterBroadcastStop).not.toHaveBeenCalled()
  })

  test("does not guard a non-broadcast dispatch (metadata.type !== 'broadcast')", async () => {
    const sentinel = new Error("sentinel: proceeded without a guard check")
    detectConversationAndContactInbox.mockRejectedValueOnce(sentinel)

    await expect(
      runFlowNode({
        flowId: "flow-1",
        conversationId: "conv-1",
        contactInboxId: "ci-1",
      }),
    ).rejects.toBe(sentinel)

    expect(findSendableBroadcast).not.toHaveBeenCalled()
    expect(resolveSendAfterBroadcastStop).not.toHaveBeenCalled()
  })

  test("initialBroadcastDispatch: true is ignored when the broadcast is still sendable (no reset, no skip)", async () => {
    findSendableBroadcast.mockResolvedValue({ id: "broadcast-1" })
    const sentinel = new Error("sentinel: proceeded past guard")
    detectConversationAndContactInbox.mockRejectedValueOnce(sentinel)

    await expect(runFlowNode(initialDispatchJobData)).rejects.toBe(sentinel)

    expect(resolveSendAfterBroadcastStop).not.toHaveBeenCalled()
  })
})

describe("runFlowNode — a target removed from the flow", () => {
  beforeEach(() => {
    integrationQueueAdd.mockClear()
    detectConversationAndContactInbox.mockReset().mockResolvedValue({
      conversation: makeConversation(),
      contactInbox: makeContactInbox(),
    })
    detectFlowVersion.mockReset().mockResolvedValue({
      flowVersion: makeFlowVersion([]),
      useLatestFlowVersion: true,
    })
  })

  const jobData: IntegrationJobRunFlowNode["data"] = {
    flowId: "flow-1",
    conversationId: "conv-1",
    contactInboxId: "ci-1",
    nodeId: "deleted-node",
  }

  test("runs the pending continuation instead of failing", async () => {
    await runFlowNode({
      ...jobData,
      thenSendFlow: { ...jobData, nodeId: "outer" },
    })

    const queued = integrationQueueAdd.mock.calls.map(
      ([, job]) => (job as { data: { nodeId?: string } }).data.nodeId,
    )
    expect(queued).toEqual(["outer"])
  })

  test("still fails when there is no continuation to save", async () => {
    await expect(runFlowNode(jobData)).rejects.toThrow(
      "FlowVersion does not contain start node",
    )
    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })
})

describe("runStepsAndQuickReplies — quick reply settings", () => {
  beforeEach(() => {
    integrationQueueAdd.mockClear()
    armQuickReplySettings.mockClear()
    clearQuickReplyPendingOnFlowEntry.mockClear()
  })

  const quickReply = makeQuickReply("qr-1", "Yes")
  const carrierStep = {
    id: "s-1",
    stepType: "sendText",
    text: "Hi",
    buttons: [],
  } as unknown as BaseStepSchema

  test("arms after the carrier step on a node entry", async () => {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    const sendSpy = mockSpy(flowStepHandlers, "sendText").mockResolvedValue({
      status: "success",
      result: null,
    })
    try {
      const details = { steps: [carrierStep], quickReplies: [quickReply] }
      await runStepsAndQuickReplies({
        ...makeBaseProps(),
        details,
        targetType: "node",
        targetId: "node-1",
        targetNodeId: "node-1",
        triggerNextNode: false,
      })
      expect(clearQuickReplyPendingOnFlowEntry).toHaveBeenCalledOnce()
      expect(sendSpy).toHaveBeenCalledOnce()
      expect(armQuickReplySettings).toHaveBeenCalledWith(
        expect.objectContaining({ nodeId: "node-1", details }),
      )
    } finally {
      sendSpy.mockRestore()
    }
  })

  test("does not arm or clear for a tapped quick reply target", async () => {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    const sendSpy = mockSpy(flowStepHandlers, "sendText").mockResolvedValue({
      status: "success",
      result: null,
    })
    try {
      await runStepsAndQuickReplies({
        ...makeBaseProps(),
        details: {
          ...makeQuickReply("qr-1", "Yes"),
          steps: [carrierStep],
          quickReplies: [quickReply],
        },
        targetType: "quickReply",
        targetId: "qr-1",
        targetNodeId: "node-1",
        triggerNextNode: false,
      })
      expect(sendSpy).toHaveBeenCalledOnce()
      expect(armQuickReplySettings).not.toHaveBeenCalled()
      expect(clearQuickReplyPendingOnFlowEntry).not.toHaveBeenCalled()
    } finally {
      sendSpy.mockRestore()
    }
  })
})

describe("WhatsApp Flow response postback", () => {
  // Flow and button ids are 17-digit snowflakes; anything shorter does not decode.
  const FLOW_ID = "11612473309626368"
  const BUTTON_ID = "11612473309626369"
  const flowResponse = { docs: [{ id: "111" }] }
  const flowFiles = {
    docs: [
      {
        mediaId: "111",
        fileName: "Pass.pdf",
        mimeType: "application/pdf",
        size: 10,
        url: "https://storage.example.com/111-pass.pdf",
      },
    ],
  }

  beforeEach(() => {
    applyWhatsappFlowResponseSideEffects.mockClear()
    detectConversationAndContactInbox.mockReset()
    detectConversationAndContactInbox.mockResolvedValue({
      conversation: makeConversation(),
      contactInbox: { ...makeContactInbox(), channel: "whatsapp" },
    })
    const whatsappFlowStep = {
      id: "step-wa",
      stepType: "whatsappFlow",
      text: "body",
      buttons: [
        {
          id: BUTTON_ID,
          label: "Go",
          buttonType: null,
          beforeStep: null,
          steps: [],
        },
      ],
      inboxId: null,
      flow: {
        id: "1",
        sourceId: "wa-flow-1",
        startScreenId: "SCREEN_1",
        fieldMappings: [],
      },
    }
    const node: FlowNode = {
      id: "wa-node",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: {
        name: "WA",
        isStartNode: true,
        details: { steps: [whatsappFlowStep] } as never,
      },
    }
    detectFlowVersion.mockReset()
    detectFlowVersion.mockResolvedValue({
      flowVersion: makeFlowVersion([node]),
      useLatestFlowVersion: true,
    })
  })

  const run = (payload: Record<string, unknown>, messageId = "msg-1") =>
    runFlowPostback({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: encodeButtonPayload({ flowId: FLOW_ID, buttonId: BUTTON_ID }),
      ref: null,
      messageId,
      payload,
    } as never)

  test("hands the stored files of the response to the step's side effects", async () => {
    await run({ waFlowResponse: flowResponse, flowFiles })

    expect(applyWhatsappFlowResponseSideEffects).toHaveBeenCalledWith(
      expect.objectContaining({ flowResponse, flowFiles, messageId: "msg-1" }),
    )
  })

  test("a response without files passes none", async () => {
    await run({ waFlowResponse: flowResponse })

    expect(applyWhatsappFlowResponseSideEffects).toHaveBeenCalledWith(
      expect.objectContaining({ flowResponse, flowFiles: undefined }),
    )
  })
})

describe("poll button taps", () => {
  const POLL_BUTTON_ID = "11612473309626371"

  beforeEach(() => {
    integrationQueueAdd.mockClear()
    chatQueueAdd.mockClear()
    vi.mocked(logger.warn).mockClear()
    findRichResponseByButton.mockReset()
    handlePollTap.mockClear()
    detectFlowVersion.mockReset()
    detectConversationAndContactInbox.mockReset()
    detectConversationAndContactInbox.mockResolvedValue({
      conversation: makeConversation(),
      contactInbox: { ...makeContactInbox(), channel: "whatsapp" },
    })
  })

  function pollAction() {
    return encodeButtonPayload({ flowId: "0", buttonId: POLL_BUTTON_ID })
  }

  function tap() {
    return runFlowPostback({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: pollAction(),
      messageId: "msg-1",
      ref: null,
    } as never)
  }

  test("a stored poll_vote payload is handed to handlePollTap, not to a flow", async () => {
    findRichResponseByButton.mockResolvedValue({
      executionId: "exec-1",
      buttonPayloads: {
        [POLL_BUTTON_ID]: {
          executionId: "exec-1",
          payload: { type: "poll_vote", pollId: "p1", candidateId: "c1" },
        },
      },
    })

    await tap()

    expect(handlePollTap).toHaveBeenCalledTimes(1)
    expect(handlePollTap.mock.calls[0]?.[0]).toMatchObject({
      payload: { type: "poll_vote", pollId: "p1", candidateId: "c1" },
    })
    expect(detectFlowVersion).not.toHaveBeenCalled()
  })

  test("looks the payload up with the extended poll window, not the 7-day default", async () => {
    findRichResponseByButton.mockResolvedValue(null)
    const before = Date.now()

    await tap()

    const params = findRichResponseByButton.mock.calls[0]?.[0] as {
      sinceTime?: Date
    }
    expect(params.sinceTime).toBeInstanceOf(Date)
    const ageMs = before - (params.sinceTime as Date).getTime()
    expect(ageMs).toBeGreaterThanOrEqual(89 * 24 * 60 * 60 * 1000)
  })

  test("a non-poll tap keeps the default lookback (no sinceTime)", async () => {
    findRichResponseByButton.mockResolvedValue(null)
    detectFlowVersion.mockRejectedValue(
      new SdkException("flow", "notFound" as never),
    )

    await runFlowPostback({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action: encodeButtonPayload({
        flowId: "123",
        buttonId: "11612473309626372",
      }),
      messageId: "msg-1",
      ref: null,
    } as never).catch(() => undefined)

    const params = findRichResponseByButton.mock.calls[0]?.[0] as {
      sinceTime?: Date
    }
    expect(params.sinceTime).toBeUndefined()
    expect(handlePollTap).not.toHaveBeenCalled()
  })

  test("an unresolved poll tap sends the Polls list instead of silently skipping", async () => {
    findRichResponseByButton.mockResolvedValue(null)

    await tap()

    expect(handlePollTap).toHaveBeenCalledTimes(1)
    expect(handlePollTap.mock.calls[0]?.[0]).toMatchObject({
      payload: { type: "poll_list" },
    })
    expect(detectFlowVersion).not.toHaveBeenCalled()
  })
})

describe("runStepsAndQuickReplies — instruction text before a Get User Data question", () => {
  async function runFirstStep(steps: BaseStepSchema[]) {
    const { flowStepHandlers } = await import(
      "../src/integration/handlers/step"
    )
    const sendText = mockSpy(flowStepHandlers, "sendText").mockResolvedValue({
      status: "success",
      result: null,
    })
    await runStepsAndQuickReplies({
      ...makeBaseProps(),
      details: { steps },
      startFromStepId: steps[0]?.id,
    })
    const [props] = sendText.mock.calls[0] as [
      { precedesStepQuestion?: boolean },
    ]
    sendText.mockRestore()
    return props
  }

  test("marks a message step followed by a Get User Data step in the same node", async () => {
    const props = await runFirstStep([
      { ...makeStep("sendText"), id: "text" },
      { ...makeStep("getUserData"), id: "question" },
    ])
    expect(props.precedesStepQuestion).toBe(true)
  })

  test("does not mark a message step with no question after it", async () => {
    const props = await runFirstStep([
      { ...makeStep("sendText"), id: "text" },
      { ...makeStep("sendText"), id: "more" },
    ])
    expect(props.precedesStepQuestion).toBe(false)
  })
})

describe("button clicks counted at the flow job", () => {
  const FLOW_ID = "11612473309626368"
  const BUTTON_ID = "11612473309626370"
  const BROADCAST_ID = "11612473309626380"
  const SEQUENCE_STEP_ID = "11612473309626381"
  const COMMENT_AUTOMATION_ID = "11612473309626382"

  const sources = {
    broadcast: { broadcastId: BROADCAST_ID },
    "sequence step": { sequenceStepId: SEQUENCE_STEP_ID },
    "comment automation": { commentAutomationId: COMMENT_AUTOMATION_ID },
  } as const
  const sourceCases = Object.entries(sources)

  const deletedFlow = () =>
    detectFlowVersion.mockRejectedValue(
      new SdkException("FlowVersion not found"),
    )
  const unresolvedFlows = [
    ["a deleted or unpublished flow", deletedFlow],
    ["a republished flow without the button", mockFlowWithoutTheButton],
  ] as const

  const clickEvents = () =>
    vi.mocked(emit).mock.calls.filter(([type]) => type === "flow:clicked")

  const expectedContext = {
    workspaceId: "ws-1",
    contactId: "contact-1",
    conversationId: "conv-1",
    channel: "whatsapp",
    contactInboxId: "ci-1",
  }

  beforeEach(() => {
    vi.mocked(emit).mockReset()
    vi.mocked(emit).mockResolvedValue(undefined)
    integrationQueueAdd.mockClear()
    vi.mocked(logger.warn).mockClear()
    findRichResponseByButton.mockReset()
    findRichResponseByButton.mockResolvedValue(null)
    detectFlowVersion.mockReset()
    detectConversationAndContactInbox.mockReset()
    detectConversationAndContactInbox.mockResolvedValue({
      conversation: makeConversation(),
      contactInbox: { ...makeContactInbox(), channel: "whatsapp" },
    })
  })

  function mockFlowWithQuickReply() {
    const node = {
      id: "node-1",
      position: { x: 0, y: 0 },
      measured: { width: 100, height: 100 },
      data: {
        name: "node-1",
        isStartNode: false,
        details: { steps: [], quickReplies: [makeQuickReply(BUTTON_ID)] },
      },
    } as FlowNode
    detectFlowVersion.mockResolvedValue({
      flowVersion: makeFlowVersion([node], []),
      useLatestFlowVersion: true,
    })
  }

  function mockFlowWithoutTheButton() {
    detectFlowVersion.mockResolvedValue({
      flowVersion: makeFlowVersion([], []),
      useLatestFlowVersion: true,
    })
  }

  function mockStartNodeFlow() {
    const node = (id: string, isStartNode: boolean) =>
      ({
        id,
        position: { x: 0, y: 0 },
        measured: { width: 100, height: 100 },
        data: { name: id, isStartNode, details: { steps: [] } },
      }) as FlowNode
    detectFlowVersion.mockResolvedValue({
      flowVersion: makeFlowVersion(
        [node("start", true), node("next", false)],
        [
          {
            id: "e1",
            source: "start",
            sourceHandle: "start",
            target: "next",
            targetHandle: "input",
          },
        ],
      ),
      useLatestFlowVersion: true,
    })
  }

  const tap = (
    run: typeof runFlowPostback,
    action: string,
    extra: Record<string, unknown> = {},
  ) =>
    run({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      action,
      messageId: "msg-1",
      ref: null,
      ...extra,
    } as never)

  const buttonAction = (source: Record<string, string> = {}) =>
    encodeButtonPayload({ flowId: FLOW_ID, buttonId: BUTTON_ID, ...source })

  const flowAction = (source: Record<string, string> = {}) =>
    encodeButtonPayload({ flowId: FLOW_ID, ...source })

  describe("a tap that resolves to a button of the flow", () => {
    test("emits the click of that node, with its source", async () => {
      mockFlowWithQuickReply()

      await tap(runFlowQuickReply, buttonAction(sources.broadcast))

      expect(clickEvents()).toEqual([
        [
          "flow:clicked",
          {
            nodeId: "node-1",
            context: expectedContext,
            action: {
              flowId: FLOW_ID,
              buttonId: BUTTON_ID,
              broadcastId: BROADCAST_ID,
              sequenceStepId: "",
              commentAutomationId: undefined,
              clickType: "quick_reply",
            },
            occurredAt: expect.any(Date),
          },
        ],
      ])
    })

    test("a delivery-status run is not a click", async () => {
      mockFlowWithQuickReply()

      await tap(runFlowPostback, buttonAction(sources.broadcast), {
        webhookType: "messageStatus",
      })

      expect(clickEvents()).toEqual([])
    })
  })

  describe("a payload bound to a flow but to no button", () => {
    test.each(
      sourceCases,
    )("credits its %s and still runs the flow", async (_name, source) => {
      mockStartNodeFlow()

      await tap(runFlowPostback, flowAction(source))

      expect(clickEvents()).toEqual([
        [
          "flow:clicked",
          {
            context: expectedContext,
            action: {
              flowId: FLOW_ID,
              clickType: "button",
              sequenceStepId: "",
              ...source,
            },
            occurredAt: expect.any(Date),
          },
        ],
      ])
      expect(integrationQueueAdd).toHaveBeenCalledOnce()
    })

    test("a quick reply is reported as a quick reply", async () => {
      mockStartNodeFlow()

      await tap(runFlowQuickReply, flowAction(sources.broadcast))

      expect(clickEvents()[0]?.[1]).toMatchObject({
        action: { clickType: "quick_reply" },
      })
    })

    test("a payload that names no source (an ad) emits nothing", async () => {
      mockStartNodeFlow()

      await tap(runFlowPostback, flowAction())

      expect(clickEvents()).toEqual([])
      expect(integrationQueueAdd).toHaveBeenCalledOnce()
    })

    test("a deleted flow still credits the source, and is skipped as before", async () => {
      deletedFlow()

      await expect(
        tap(runFlowPostback, flowAction(sources.broadcast)),
      ).resolves.toBeUndefined()

      expect(clickEvents()).toHaveLength(1)
      expect(integrationQueueAdd).not.toHaveBeenCalled()
      expect(logger.warn).toHaveBeenCalledWith(
        expect.anything(),
        "runFlowPostback: bare flow ID could not be resolved, skipping",
      )
    })

    test("a delivery-status run is not a click", async () => {
      mockStartNodeFlow()

      await tap(runFlowPostback, flowAction(sources.broadcast), {
        webhookType: "messageStatus",
      })

      expect(clickEvents()).toEqual([])
    })

    test("a failed emit fails the job before the flow runs, so the retry counts and runs once", async () => {
      mockStartNodeFlow()
      vi.mocked(emit).mockRejectedValueOnce(new Error("redis down"))

      await expect(
        tap(runFlowPostback, flowAction(sources.broadcast)),
      ).rejects.toThrow("redis down")

      expect(integrationQueueAdd).not.toHaveBeenCalled()
    })
  })

  describe.each(unresolvedFlows)("a button of %s", (_name, arrange) => {
    test.each(
      sourceCases,
    )("credits its %s and runs nothing", async (_sourceName, source) => {
      arrange()

      await tap(runFlowPostback, buttonAction(source))

      expect(clickEvents()).toEqual([
        [
          "flow:clicked",
          {
            context: expectedContext,
            action: {
              flowId: FLOW_ID,
              buttonId: BUTTON_ID,
              clickType: "button",
              sequenceStepId: "",
              commentAutomationId: undefined,
              broadcastId: undefined,
              ...source,
            },
            occurredAt: expect.any(Date),
          },
        ],
      ])
      expect(integrationQueueAdd).not.toHaveBeenCalled()
    })

    test("a quick reply is reported as a quick reply", async () => {
      arrange()

      await tap(runFlowQuickReply, buttonAction(sources.broadcast))

      expect(clickEvents()[0]?.[1]).toMatchObject({
        action: { clickType: "quick_reply" },
      })
    })

    test("a payload that names no source emits nothing", async () => {
      arrange()

      await tap(runFlowPostback, buttonAction())

      expect(clickEvents()).toEqual([])
    })

    test("a delivery-status run is not a click", async () => {
      arrange()

      await tap(runFlowPostback, buttonAction(sources.broadcast), {
        webhookType: "messageStatus",
      })

      expect(clickEvents()).toEqual([])
    })
  })

  test("an unresolved flow keeps its skip log", async () => {
    deletedFlow()
    await tap(runFlowPostback, buttonAction(sources.broadcast))
    expect(logger.warn).toHaveBeenCalledWith(
      expect.anything(),
      "runFlowPostback: flow version could not be resolved, skipping",
    )

    mockFlowWithoutTheButton()
    await tap(runFlowPostback, buttonAction(sources.broadcast))
    expect(logger.warn).toHaveBeenCalledWith(
      expect.anything(),
      "runFlowPostback: action matches no button or quick reply, skipping",
    )
  })

  test("a failure that is not a missing flow fails the job and counts nothing", async () => {
    detectFlowVersion.mockRejectedValue(new Error("connection reset"))

    await expect(
      tap(runFlowPostback, buttonAction(sources.broadcast)),
    ).rejects.toThrow("connection reset")

    expect(clickEvents()).toEqual([])
  })

  test("a rich response button is answered from the stored response and is not a template click", async () => {
    findRichResponseByButton.mockResolvedValue({
      executionId: "exec-1",
      buttonPayloads: {
        [BUTTON_ID]: {
          executionId: "exec-1",
          payload: { type: "text", text: "hi" },
        },
      },
    })

    await tap(runFlowPostback, buttonAction(sources.broadcast))

    expect(clickEvents()).toEqual([])
    expect(detectFlowVersion).not.toHaveBeenCalled()
  })
})
