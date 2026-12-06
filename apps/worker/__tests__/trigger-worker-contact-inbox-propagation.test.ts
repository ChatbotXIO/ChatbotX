import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// Queue -> worker seam (§5.6): verifies the trigger worker correctly
// round-trips a contactInboxId that a producer threaded through the shared
// metadata bag (via withContactInboxMetadata on the emitter side) back out
// with extractContactInboxId, and propagates it into
// TriggerExecutorService.execute's TriggerExecutionInput — the second
// argument now takes {contactId, contactInboxId} instead of a bare
// contactId string.
// ---------------------------------------------------------------------------

type TriggerWorkerJob = {
  timestamp: number
  opts: { delay?: number }
  data: {
    type: string
    data: {
      workspaceId: string
      contactId: string
      eventType: string
      eventData: Record<string, unknown>
      timestamp: Date
      source?: string
      channelOriginated?: boolean
    }
  }
}

type TriggerWorkerProcessor = (job: TriggerWorkerJob) => Promise<void>

const state = vi.hoisted(() => ({
  processor: undefined as TriggerWorkerProcessor | undefined,
  workerClose: vi.fn(async () => undefined),
  workerOn: vi.fn(),
  ensureBootstrapped: vi.fn(async () => undefined),
  isBlockedWorkspace: vi.fn(async () => false),
  resolveWorkspaceId: vi.fn(async () => "ws-1"),
  findMatchingTriggers: vi.fn(),
  triggerExecute: vi.fn(async () => undefined),
  runWithWebhookExecutionContext: vi.fn(
    async (_ctx: unknown, fn: () => unknown) => await fn(),
  ),
  flushAllPendingWorkspaceRealtimeEvents: vi.fn(async () => undefined),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock("bullmq", () => {
  class WorkerMock {
    close = state.workerClose
    on = state.workerOn

    constructor(
      _queueName: unknown,
      processor: TriggerWorkerProcessor,
      _options: unknown,
    ) {
      state.processor = processor
    }
  }

  return { Worker: WorkerMock }
})

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal()),
  defaultWorkerOptions: {},
  getRedisConnection: () => ({}),
  getQueueConnection: () => ({}),
  queueNames: { enum: { trigger: "trigger" } },
  TriggerJobAction: { evaluateTriggers: "evaluateTriggers" },
}))

vi.mock("@chatbotx.io/business", () => ({
  flushAllPendingWorkspaceRealtimeEvents:
    state.flushAllPendingWorkspaceRealtimeEvents,
}))

vi.mock("@chatbotx.io/sdk", async (importOriginal) => ({
  ...(await importOriginal()),
  SdkException: class SdkException extends Error {},
}))

vi.mock("@chatbotx.io/events/context", () => ({
  runWithWebhookExecutionContext: (...args: [unknown, () => unknown]) =>
    state.runWithWebhookExecutionContext(...args),
}))

// extractContactInboxId is the real implementation (re-declared here rather
// than importActual'd, to avoid pulling @chatbotx.io/events' full barrel —
// TriggerEventEmitter/WebhookEventEmitter — into this narrow worker-seam
// test). Its own behavior is covered exhaustively by
// packages/events/__tests__/contact-inbox-context.test.ts; this test only
// needs the exact same key contract to prove the worker wires it correctly.
const CONTACT_INBOX_METADATA_KEY = "contactInboxId"
vi.mock("@chatbotx.io/events", () => ({
  decisionFlowOriginSchema: {
    safeParse: () => ({ success: false }),
  },
  extractContactInboxId: (eventData: Record<string, unknown> | undefined) => {
    const value = eventData?.[CONTACT_INBOX_METADATA_KEY]
    return typeof value === "string" && value.length > 0 ? value : undefined
  },
  // Same contract as the real one (covered in packages/events): only a
  // post-comment event with its three ids yields the comment's reference.
  extractPostCommentRef: (
    eventType: string,
    eventData: Record<string, unknown> | undefined,
  ) =>
    eventType === "contactCommentedOnPost" && eventData?.channelPostId
      ? {
          channelPostId: eventData.channelPostId,
          commentMessageId: eventData.commentMessageId,
          commentMessageCreatedAt: eventData.commentMessageCreatedAt,
        }
      : undefined,
}))

vi.mock("../src/lib/bootstrap", () => ({
  ensureBootstrapped: () => state.ensureBootstrapped(),
}))

vi.mock("../src/lib/is-blocked-workspace", () => ({
  isBlockedWorkspace: (workspaceId: string | undefined) =>
    state.isBlockedWorkspace(workspaceId),
}))

vi.mock("../src/lib/resolve-workspace-id", () => ({
  resolveWorkspaceId: (data: unknown) => state.resolveWorkspaceId(data),
}))

vi.mock("../src/lib/logger", () => ({
  logger: {
    info: (...args: unknown[]) => state.loggerInfo(...args),
    error: (...args: unknown[]) => state.loggerError(...args),
  },
}))

vi.mock("../src/trigger/services/trigger-matcher.service", () => ({
  TriggerMatcherService: class {
    findMatchingTriggers = (...args: unknown[]) =>
      state.findMatchingTriggers(...args)
  },
}))

vi.mock("../src/trigger/services/trigger-executor.service", () => ({
  TriggerExecutorService: class {
    execute = (...args: unknown[]) => state.triggerExecute(...args)
  },
}))

await import("../src/trigger/worker")

const runTriggerJob = async (
  eventData: Record<string, unknown>,
  eventType = "tagApplied",
): Promise<void> => {
  if (!state.processor) {
    throw new Error("Trigger worker processor was not captured")
  }
  await state.processor({
    timestamp: 0,
    opts: {},
    data: {
      type: "evaluateTriggers",
      data: {
        workspaceId: "ws-1",
        contactId: "contact-1",
        eventType,
        eventData,
        timestamp: new Date("2026-08-27T00:00:00Z"),
      },
    },
  })
}

describe("trigger worker — queue-to-executor contactInboxId propagation", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.isBlockedWorkspace.mockResolvedValue(false)
    state.resolveWorkspaceId.mockResolvedValue("ws-1")
    state.runWithWebhookExecutionContext.mockImplementation(
      async (_ctx: unknown, fn: () => unknown) => await fn(),
    )
    state.findMatchingTriggers.mockResolvedValue([
      { id: "trigger-1", workspaceId: "ws-1", actions: [] },
    ])
  })

  test("extracts a threaded contactInboxId from eventData and passes it to TriggerExecutorService.execute", async () => {
    await runTriggerJob({ contactInboxId: "11669088263749632", tagId: "tag-1" })

    expect(state.triggerExecute).toHaveBeenCalledTimes(1)
    expect(state.triggerExecute).toHaveBeenCalledWith(
      { id: "trigger-1", workspaceId: "ws-1", actions: [] },
      expect.objectContaining({
        contactId: "contact-1",
        contactInboxId: "11669088263749632",
        decisionFlowOrigin: undefined,
        occurrenceId: undefined,
      }),
    )
  })

  test("hands a post-comment event's comment to the executor, and no other event's", async () => {
    const comment = {
      channelPostId: "900",
      commentMessageId: "5000",
      commentMessageCreatedAt: "2026-11-24T10:00:00.000Z",
    }

    await runTriggerJob(comment, "contactCommentedOnPost")
    await runTriggerJob(comment)

    expect(state.triggerExecute).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({ postComment: comment }),
    )
    expect(state.triggerExecute).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({ postComment: undefined }),
    )
  })

  test("propagates undefined when eventData carries no contactInboxId (already-queued jobs, schema-precludes-attribution events)", async () => {
    await runTriggerJob({ tagId: "tag-1" })

    expect(state.triggerExecute).toHaveBeenCalledWith(
      { id: "trigger-1", workspaceId: "ws-1", actions: [] },
      expect.objectContaining({
        contactId: "contact-1",
        contactInboxId: undefined,
        decisionFlowOrigin: undefined,
        occurrenceId: undefined,
      }),
    )
  })

  test("propagates undefined when eventData carries a malformed (non-string) contactInboxId", async () => {
    await runTriggerJob({ contactInboxId: 12_345 })

    expect(state.triggerExecute).toHaveBeenCalledWith(
      { id: "trigger-1", workspaceId: "ws-1", actions: [] },
      expect.objectContaining({
        contactId: "contact-1",
        contactInboxId: undefined,
        decisionFlowOrigin: undefined,
        occurrenceId: undefined,
      }),
    )
  })

  test("drains realtime events after a failed worker close", async () => {
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never)
    const closeFailure = new Error("close failed")
    state.workerClose.mockRejectedValueOnce(closeFailure)

    process.emit("SIGTERM")

    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledWith(1)
    })
    expect(state.flushAllPendingWorkspaceRealtimeEvents).toHaveBeenCalledOnce()
    expect(state.workerClose.mock.invocationCallOrder[0]).toBeLessThan(
      state.flushAllPendingWorkspaceRealtimeEvents.mock
        .invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    )
    exit.mockRestore()
  })
})
