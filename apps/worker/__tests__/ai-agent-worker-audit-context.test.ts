import { getAuditActor } from "@chatbotx.io/business/audit"
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deferBlocked: vi.fn(),
  cleanupOrphanedIntegrationOnce: vi.fn(),
  ensureBootstrapped: vi.fn(async () => undefined),
  loggerError: vi.fn(),
  loggerWarn: vi.fn(),
  heavyQueueAdd: vi.fn(),
  isBlockedWorkspace: vi.fn(),
  processAutomatedResponse: vi.fn(),
  processHandoffReentry: vi.fn(),
  processCommentAIReply: vi.fn(),
  processJob: undefined as undefined | ((job: unknown) => Promise<void>),
  processStoryReplyAutomation: vi.fn(),
  processStoryMentionAutomation: vi.fn(),
  resolveWorkspaceId: vi.fn(),
  runWithWebhookExecutionContext: vi.fn(
    async (_context: unknown, callback: () => Promise<unknown>) => callback(),
  ),
  workerOptions: undefined as Record<string, unknown> | undefined,
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationIntelligenceService: { deferBlocked: mocks.deferBlocked },
  flushAllPendingWorkspaceRealtimeEvents: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
  return {
    ...actual,
    defaultWorkerOptions: {},
    getHeavyJobOptions: () => ({}),
    getRedisConnection: vi.fn(),
    getQueueConnection: vi.fn(),
    HeavyJobAction: { processAIFile: "processAIFile" },
    heavyQueue: { add: mocks.heavyQueueAdd },
    queueNames: { enum: { aiAgent: "aiAgent" } },
  }
})

// Plain stubs: `bullmq` is excluded from dep pre-bundling (vitest.config.ts), so
// `importOriginal("bullmq")` cannot resolve it.
vi.mock("bullmq", () => {
  class Queue {}
  class QueueEvents {}
  class UnrecoverableError extends Error {
    constructor(message?: string) {
      super(message)
      this.name = "UnrecoverableError"
    }
  }
  return {
    Queue,
    QueueEvents,
    UnrecoverableError,
    Worker: class Worker {
      constructor(
        _queue: string,
        processJob: (job: unknown) => Promise<void>,
        options: Record<string, unknown>,
      ) {
        mocks.processJob = processJob
        mocks.workerOptions = options
      }

      on() {
        // Worker event registration is not exercised by this unit test.
      }

      close() {
        return Promise.resolve()
      }
    },
  }
})

vi.mock("@chatbotx.io/events/context", () => ({
  runWithWebhookExecutionContext: mocks.runWithWebhookExecutionContext,
}))

vi.mock("../src/env", () => ({
  env: { AI_AGENT_WORKER_CONCURRENCY: 5 },
}))

vi.mock("../src/lib/bootstrap", () => ({
  ensureBootstrapped: mocks.ensureBootstrapped,
}))
vi.mock("../src/lib/is-blocked-workspace", () => ({
  isBlockedWorkspace: mocks.isBlockedWorkspace,
}))
vi.mock("../src/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    error: mocks.loggerError,
    fatal: vi.fn(),
    info: vi.fn(),
    warn: mocks.loggerWarn,
  },
}))
vi.mock("../src/lib/resolve-workspace-id", () => ({
  resolveWorkspaceId: mocks.resolveWorkspaceId,
}))
vi.mock("../src/integration/handlers/automated-response", () => ({
  processAutomatedResponse: mocks.processAutomatedResponse,
}))
vi.mock("../src/integration/handlers/ai-agent-actions/handoff-reentry", () => ({
  processHandoffReentry: mocks.processHandoffReentry,
}))
vi.mock("../src/integration/handlers/comment-automation/ai-reply", () => ({
  processCommentAIReply: mocks.processCommentAIReply,
}))
vi.mock("../src/integration/handlers/story-reply-automation", () => ({
  processStoryReplyAutomation: mocks.processStoryReplyAutomation,
  processStoryMentionAutomation: mocks.processStoryMentionAutomation,
}))
vi.mock("../src/services/orphaned-integration-cleanup", () => ({
  cleanupOrphanedIntegrationOnce: mocks.cleanupOrphanedIntegrationOnce,
  IntegrationNotFoundError: class IntegrationNotFoundError extends Error {
    readonly channel: string
    readonly identifier: string

    constructor(channel: string, identifier: string) {
      super(`Integration not found: ${channel} ${identifier}`)
      this.channel = channel
      this.identifier = identifier
    }
  },
}))
vi.mock("../src/ai-agent/handlers/process-conversation-source", () => ({
  processConversationSource: vi.fn(),
}))
vi.mock(
  "../src/ai-agent/handlers/process-conversation-source-embedding",
  () => ({
    processConversationSourceEmbedding: vi.fn(),
  }),
)
vi.mock("../src/ai-agent/handlers/process-pending-embeddings", () => ({
  processPendingEmbedding: vi.fn(),
}))
vi.mock("../src/ai-agent/handlers/summarize-conversation", () => ({
  handleSummarizeConversation: vi.fn(),
}))

beforeAll(async () => {
  mocks.ensureBootstrapped.mockResolvedValue(undefined)
  await import("../src/ai-agent/worker")
  await vi.waitFor(() => expect(mocks.processJob).toBeTypeOf("function"))
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isBlockedWorkspace.mockResolvedValue(false)
  mocks.resolveWorkspaceId.mockResolvedValue("workspace-1")
  mocks.runWithWebhookExecutionContext.mockImplementation(
    async (_context: unknown, callback: () => Promise<unknown>) => callback(),
  )
})

describe("ai-agent worker audit context", () => {
  test("dispatches a handoff re-entry job through the webhook context", async () => {
    await mocks.processJob?.({
      id: "job-handoff-reentry",
      data: {
        type: "processHandoffReentry",
        data: {
          conversationId: "conversation-1",
          contactInboxId: "contact-inbox-1",
          messageId: "message-1",
        },
      },
    })

    expect(mocks.processHandoffReentry).toHaveBeenCalledWith({
      conversationId: "conversation-1",
      contactInboxId: "contact-inbox-1",
      messageId: "message-1",
    })
  })

  test("forwards legacy AI file jobs to heavy within the audit context", async () => {
    let capturedActor: ReturnType<typeof getAuditActor>
    mocks.heavyQueueAdd.mockImplementationOnce(() => {
      capturedActor = getAuditActor()
    })

    await mocks.processJob?.({
      id: "job-1",
      data: { type: "processAIFile", data: { aiFileId: "ai-file-1" } },
    })

    expect(capturedActor).toEqual(
      expect.objectContaining({
        workspaceId: "workspace-1",
        source: "ai-agent:processAIFile",
      }),
    )
    expect(mocks.heavyQueueAdd).toHaveBeenCalledWith(
      "processAIFile",
      {
        type: "processAIFile",
        data: { aiFileId: "ai-file-1" },
      },
      { jobId: "heavy-ai-file-ai-file-1" },
    )
  })

  test("does not forward a job for a blocked workspace", async () => {
    mocks.isBlockedWorkspace.mockResolvedValue(true)

    await mocks.processJob?.({
      id: "job-1",
      data: { type: "processAIFile", data: { aiFileId: "ai-file-1" } },
    })

    expect(mocks.heavyQueueAdd).not.toHaveBeenCalled()
  })

  test("defers the precise analysis revision when its workspace is blocked", async () => {
    mocks.isBlockedWorkspace.mockResolvedValue(true)
    const data = {
      workspaceId: "workspace-1",
      conversationId: "2",
      episodeId: "3",
      sourceRevision: 4,
      settingsVersion: 5,
      dueAt: new Date(0).toISOString(),
    }
    await mocks.processJob?.({
      id: "job-2",
      data: { type: "analyzeConversation", data },
    })
    expect(mocks.deferBlocked).toHaveBeenCalledWith(data)
    expect(mocks.runWithWebhookExecutionContext).not.toHaveBeenCalled()
  })

  test("uses the dedicated concurrency setting", () => {
    expect(mocks.workerOptions?.concurrency).toBe(5)
  })

  test("routes all three Phase 1 reply actions through the ai-agent worker", async () => {
    const jobs = [
      {
        type: "processAutomatedResponse",
        data: {
          conversationId: "conversation-1",
          contactInboxId: "contact-inbox-1",
          messageId: "message-1",
        },
      },
      {
        type: "commentAIReply",
        data: {
          automationId: "automation-1",
          integrationType: "messenger",
          integrationIdentifier: "page-1",
          workspaceId: "workspace-1",
          conversationId: "conversation-1",
          contactInboxId: "contact-inbox-1",
          commentId: "comment-1",
          agentId: "agent-1",
          replyChannel: "public",
          channelType: "messenger",
          message: "hello",
        },
      },
      {
        type: "processStoryReplyAutomation",
        data: {
          workspaceId: "workspace-1",
          conversationId: "conversation-1",
          contactInboxId: "contact-inbox-1",
          messageId: "message-1",
          storyId: "story-1",
          channelType: "instagram",
        },
      },
      {
        type: "processStoryMentionAutomation",
        data: {
          workspaceId: "workspace-1",
          conversationId: "conversation-1",
          contactInboxId: "contact-inbox-1",
          messageId: "message-2",
          channelType: "instagram",
        },
      },
    ]

    for (const [index, data] of jobs.entries()) {
      // BullMQ attempt fields: `commentAIReply` reads them to decide whether a
      // send failure is terminal (and so worth recording on the analytics row).
      await mocks.processJob?.({
        id: `job-${index}`,
        data,
        attemptsMade: 0,
        opts: { attempts: 2 },
      })
    }

    expect(mocks.processAutomatedResponse).toHaveBeenCalledWith(jobs[0]?.data)
    // `true` — attempt 1 of 2, so a throw still has a retry coming.
    expect(mocks.processCommentAIReply).toHaveBeenCalledWith(
      jobs[1]?.data,
      true,
    )
    expect(mocks.processStoryReplyAutomation).toHaveBeenCalledWith(
      jobs[2]?.data,
    )
    expect(mocks.processStoryMentionAutomation).toHaveBeenCalledWith(
      jobs[3]?.data,
    )
    expect(mocks.runWithWebhookExecutionContext).toHaveBeenCalledTimes(1)
    expect(mocks.runWithWebhookExecutionContext).toHaveBeenCalledWith(
      { source: "webhook" },
      expect.any(Function),
    )
  })

  test("rejects invalid payloads before resolving workspace or invoking handlers", async () => {
    await expect(
      mocks.processJob?.({
        id: "job-invalid",
        data: {
          type: "processAutomatedResponse",
          data: {
            conversationId: { id: "conversation-1" },
            contactInboxId: "contact-inbox-1",
            messageId: "message-1",
          },
        },
      }),
    ).rejects.toThrow()

    expect(mocks.resolveWorkspaceId).not.toHaveBeenCalled()
    expect(mocks.processAutomatedResponse).not.toHaveBeenCalled()
  })

  test("completes orphaned channel integrations without retry", async () => {
    const { IntegrationNotFoundError } = await import(
      "../src/services/orphaned-integration-cleanup"
    )
    const orphanedIntegrationError = new IntegrationNotFoundError(
      "messenger",
      "page-1",
    )
    mocks.processAutomatedResponse.mockRejectedValue(orphanedIntegrationError)

    await expect(
      mocks.processJob?.({
        id: "job-orphaned-integration",
        data: {
          type: "processAutomatedResponse",
          data: {
            conversationId: "conversation-1",
            contactInboxId: "contact-inbox-1",
            messageId: "message-1",
          },
        },
      }),
    ).resolves.toBeUndefined()

    expect(mocks.cleanupOrphanedIntegrationOnce).toHaveBeenCalledWith(
      orphanedIntegrationError,
    )
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      {
        channel: "messenger",
        identifier: "page-1",
        jobType: "processAutomatedResponse",
      },
      "Integration not found for inbound event; skipping job",
    )
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  test("completes orphaned handoff re-entry integrations without retry", async () => {
    const { IntegrationNotFoundError } = await import(
      "../src/services/orphaned-integration-cleanup"
    )
    const orphanedIntegrationError = new IntegrationNotFoundError(
      "messenger",
      "page-1",
    )
    mocks.processHandoffReentry.mockRejectedValueOnce(orphanedIntegrationError)

    await expect(
      mocks.processJob?.({
        id: "job-orphaned-handoff-reentry",
        data: {
          type: "processHandoffReentry",
          data: {
            conversationId: "conversation-1",
            contactInboxId: "contact-inbox-1",
            messageId: "message-1",
          },
        },
      }),
    ).resolves.toBeUndefined()

    expect(mocks.cleanupOrphanedIntegrationOnce).toHaveBeenCalledWith(
      orphanedIntegrationError,
    )
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      {
        channel: "messenger",
        identifier: "page-1",
        jobType: "processHandoffReentry",
      },
      "Integration not found for inbound event; skipping job",
    )
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  test("completes orphaned comment AI integrations without retry", async () => {
    const { IntegrationNotFoundError } = await import(
      "../src/services/orphaned-integration-cleanup"
    )
    const orphanedIntegrationError = new IntegrationNotFoundError(
      "messenger",
      "page-1",
    )
    mocks.processCommentAIReply.mockRejectedValueOnce(orphanedIntegrationError)

    await expect(
      mocks.processJob?.({
        id: "job-orphaned-comment-ai-reply",
        attemptsMade: 1,
        opts: { attempts: 2 },
        data: {
          type: "commentAIReply",
          data: {
            automationId: "automation-1",
            integrationType: "messenger",
            integrationIdentifier: "page-1",
            workspaceId: "workspace-1",
            conversationId: "conversation-1",
            contactInboxId: "contact-inbox-1",
            commentId: "comment-1",
            agentId: "agent-1",
            replyChannel: "private",
            channelType: "messenger",
            message: "hello",
          },
        },
      }),
    ).resolves.toBeUndefined()

    expect(mocks.cleanupOrphanedIntegrationOnce).toHaveBeenCalledWith(
      orphanedIntegrationError,
    )
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      {
        channel: "messenger",
        identifier: "page-1",
        jobType: "commentAIReply",
      },
      "Integration not found for inbound event; skipping job",
    )
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })
})
