import { beforeEach, describe, expect, test, vi } from "vitest"

// Boots the real `src/low/worker.ts` (which starts itself on import) and asserts
// it creates a BullMQ `Worker` on the `low` queue plus the dedicated
// `profileSnapshot` Worker, routes each LowJobAction to the correct shared
// handler, and gates every job behind `withBlockedOwnerGuard`. All of the worker's imports are mocked to keep this a
// fast, isolated unit test.

type CapturedWorker = {
  queueName: unknown
  processor: (job: {
    attemptsMade?: number
    data: unknown
    id?: string
    opts?: { attempts?: number }
  }) => Promise<unknown>
  options: Record<string, unknown>
}

const workerState = vi.hoisted(() => ({
  capturedWorkers: [] as CapturedWorker[],
  ensureBootstrapped: vi.fn(async () => undefined),
  coexistAttachmentDownload: vi.fn(async () => undefined),
  updateContactAvatar: vi.fn(async () => undefined),
  captureContactProfileSnapshot: vi.fn(async () => undefined),
  processContactInfoCapture: vi.fn(async () => undefined),
  processAdsAttributionJob: vi.fn(async () => undefined),
  processTemporaryFileDeliveryJob: vi.fn(async () => undefined),
  receiveComment: vi.fn(async () => undefined),
  handleMessageStatus: vi.fn(async () => undefined),
  contactMarkAsRead: vi.fn(async () => undefined),
  processIncomingMessage: vi.fn(async () => undefined),
  processWebhookDeliveryJob: vi.fn(async () => undefined),
  resolveWorkspaceId: vi.fn(
    async (): Promise<string | undefined> => "ws-resolved",
  ),
  deferOnLockContention: vi.fn(
    async (_job: unknown, _token: unknown, fn: () => Promise<unknown>) =>
      await fn(),
  ),
  runIntegrationJobWithWebhookContext: vi.fn(
    async (_jobData: unknown, fn: () => Promise<unknown>) => await fn(),
  ),
  finishMissedCommentReplay: vi.fn(async () => undefined),
  withBlockedOwnerGuard: vi.fn(
    async (_workspaceId: unknown, fn: () => Promise<unknown>) => await fn(),
  ),
  workerClose: vi.fn(async () => undefined),
  flushAllPendingWorkspaceRealtimeEvents: vi.fn(async () => undefined),
  workerOn: vi.fn(),
  // A plain counter: `clearMocks` would reset a vi.fn() before each test.
  zaloPersonalStarts: 0,
}))

vi.mock("bullmq", () => {
  class WorkerMock {
    close = workerState.workerClose
    on = workerState.workerOn

    constructor(
      queueName: unknown,
      processor: CapturedWorker["processor"],
      options: Record<string, unknown>,
    ) {
      workerState.capturedWorkers.push({ queueName, processor, options })
    }
  }

  return { Worker: WorkerMock }
})

vi.mock("@chatbotx.io/business/ai-platform/runtime", () => ({
  withPlatformOperation: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  LowJobAction: {
    coexistAttachmentDownload: "coexistAttachmentDownload",
    updateContactAvatar: "updateContactAvatar",
    replayMissedComment: "replayMissedComment",
    messageStatus: "messageStatus",
    contactMarkAsRead: "contactMarkAsRead",
    incomingMessageEcho: "incomingMessageEcho",
  },
  queueNames: {
    enum: {
      low: "low",
      profileSnapshot: "profileSnapshot",
      leaderboard: "leaderboard",
      contactInfoCapture: "contactInfoCapture",
      adsAttribution: "adsAttribution",
      adsSync: "adsSync",
      adsCreate: "adsCreate",
      postPublish: "postPublish",
      temporaryFileDelivery: "temporaryFileDelivery",
      webhookDelivery: "webhookDelivery",
    },
  },
  closeAllQueueEvents: vi.fn(async () => undefined),
  defaultWorkerOptions: { concurrency: 5, removeOnComplete: { count: 1000 } },
  getRedisConnection: vi.fn(() => ({})),
  getQueueConnection: vi.fn(() => ({})),
}))

vi.mock("../src/post-publish/process-job", () => ({
  processPostPublishJob: vi.fn(async () => undefined),
}))
vi.mock("../src/leaderboard/process-job", () => ({
  processLeaderboardJob: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  commentAutomationService: {
    finishMissedCommentReplay: workerState.finishMissedCommentReplay,
  },
  flushAllPendingWorkspaceRealtimeEvents:
    workerState.flushAllPendingWorkspaceRealtimeEvents,
  registerFeedAiModelChecker: vi.fn(),
  registerFeedArticleImageFinder: vi.fn(),
  registerFeedFetcher: vi.fn(),
  registerFeedImageImporter: vi.fn(),
  registerFeedPostWriter: vi.fn(),
  withBlockedOwnerGuard: workerState.withBlockedOwnerGuard,
}))

vi.mock("@chatbotx.io/ai/feed-post-writer", () => ({
  isFeedAiModelUsable: vi.fn(),
  writeFeedPost: vi.fn(),
}))

vi.mock("../src/env", () => ({
  env: {
    LOW_WORKER_CONCURRENCY: 30,
    WEBHOOK_DELIVERY_CONCURRENCY: 20,
    PROFILE_SNAPSHOT_JOBS_PER_SECOND: 5,
    LEADERBOARD_WORKER_CONCURRENCY: 10,
    CONTACT_INFO_CAPTURE_CONCURRENCY: 2,
    CONTACT_INFO_CAPTURE_JOBS_PER_SECOND: 20,
    ADS_ATTRIBUTION_CONCURRENCY: 4,
    ADS_SYNC_CONCURRENCY: 2,
    ADS_CREATE_CONCURRENCY: 2,
    ADS_ATTRIBUTION_JOBS_PER_SECOND: 100,
    TEMPORARY_FILE_DELIVERY_CONCURRENCY: 2,
    TEMPORARY_FILE_DELIVERY_MAX_PER_MINUTE: 30,
  },
}))

vi.mock("../src/temporary-file/errors", () => ({
  logDeliveryJobFailed: vi.fn(),
}))

vi.mock("../src/temporary-file/process-job", () => ({
  processTemporaryFileDeliveryJob: workerState.processTemporaryFileDeliveryJob,
}))

vi.mock("../src/lib/bootstrap", () => ({
  ensureBootstrapped: workerState.ensureBootstrapped,
}))

vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

vi.mock("../src/lib/run-job-with-audit-context", () => ({
  runJobWithAuditContext: vi.fn(
    async (_params: unknown, fn: () => Promise<unknown>) => await fn(),
  ),
}))

vi.mock("../src/integration/handlers/coexist/attachment-download", () => ({
  coexistAttachmentDownload: workerState.coexistAttachmentDownload,
}))

vi.mock("../src/integration/handlers/contact/update-avatar", () => ({
  updateContactAvatar: workerState.updateContactAvatar,
}))

vi.mock("../src/integration/handlers/capture-contact-profile-snapshot", () => ({
  captureContactProfileSnapshot: workerState.captureContactProfileSnapshot,
}))

vi.mock("../src/integration/handlers/contact-info-capture", () => ({
  processContactInfoCapture: workerState.processContactInfoCapture,
}))

vi.mock("../src/ads-sync/process-job", () => ({
  processAdsSyncJob: vi.fn(),
}))

vi.mock("../src/ads-create/process-job", () => ({
  processAdsCreateJob: vi.fn(),
}))

vi.mock("../src/ads-attribution/process-job", () => ({
  processAdsAttributionJob: workerState.processAdsAttributionJob,
}))

vi.mock("../src/integration/handlers/message-status", () => ({
  handleMessageStatus: workerState.handleMessageStatus,
}))

vi.mock("../src/integration/handlers/conversation", () => ({
  contactMarkAsRead: workerState.contactMarkAsRead,
}))

vi.mock("../src/integration/handlers/incoming-message", () => ({
  processIncomingMessage: workerState.processIncomingMessage,
}))

vi.mock("../src/integration/job-context", () => ({
  runIntegrationJobWithWebhookContext:
    workerState.runIntegrationJobWithWebhookContext,
}))

vi.mock("../src/lib/resolve-workspace-id", () => ({
  resolveWorkspaceId: workerState.resolveWorkspaceId,
}))

vi.mock("../src/lib/lock-contention-deferral", () => ({
  deferOnLockContention: workerState.deferOnLockContention,
}))

vi.mock("../src/webhook-delivery/process-job", () => ({
  processWebhookDeliveryJob: workerState.processWebhookDeliveryJob,
}))

vi.mock("../src/integration/handlers/received-message", () => ({
  receiveComment: workerState.receiveComment,
}))

vi.mock("@chatbotx.io/channel-registry/coexist/contact-resync", () => ({
  resyncConversationMessages: vi.fn(),
}))

// Zalo personal has its own tests; here only that `low` starts it.
vi.mock("../src/zalo-personal/start", () => ({
  startZaloPersonal: () => {
    workerState.zaloPersonalStarts += 1
  },
}))

// TikTok personal too: its listener and history sync have their own tests.
vi.mock("../src/tiktok-personal/start", () => ({
  startTiktokPersonal: vi.fn(),
}))

// Importing the worker module boots it exactly once (ESM module cache).
await import("../src/low/worker")
await vi.waitFor(() => {
  expect(workerState.capturedWorkers).toHaveLength(10)
})

describe("low worker process boot", () => {
  test("hosts Zalo personal (QR logins and listener supervisor) exactly once", () => {
    expect(workerState.zaloPersonalStarts).toBe(1)
  })

  beforeEach(() => {
    workerState.coexistAttachmentDownload.mockClear()
    workerState.updateContactAvatar.mockClear()
    workerState.captureContactProfileSnapshot.mockClear()
    workerState.processContactInfoCapture.mockClear()
    workerState.receiveComment.mockClear()
    workerState.handleMessageStatus.mockClear()
    workerState.contactMarkAsRead.mockClear()
    workerState.processIncomingMessage.mockClear()
    workerState.processWebhookDeliveryJob.mockClear()
    workerState.resolveWorkspaceId.mockClear()
    workerState.resolveWorkspaceId.mockResolvedValue("ws-resolved")
    workerState.deferOnLockContention.mockClear()
    workerState.runIntegrationJobWithWebhookContext.mockClear()
    workerState.finishMissedCommentReplay.mockClear()
    workerState.withBlockedOwnerGuard.mockClear()
    workerState.withBlockedOwnerGuard.mockImplementation(
      async (_workspaceId: unknown, fn: () => Promise<unknown>) => await fn(),
    )
  })

  test("boots the low Worker at the env-tunable concurrency plus the dedicated profileSnapshot and leaderboard Workers", () => {
    expect(workerState.capturedWorkers).toHaveLength(10)
    expect(workerState.capturedWorkers[0]?.queueName).toBe("low")
    expect(workerState.capturedWorkers[0]?.options.concurrency).toBe(30)
    expect(workerState.capturedWorkers[1]?.queueName).toBe("profileSnapshot")
    expect(workerState.capturedWorkers[2]?.queueName).toBe("leaderboard")
    expect(workerState.capturedWorkers[2]?.options.concurrency).toBe(10)
    expect(workerState.capturedWorkers[3]?.queueName).toBe("contactInfoCapture")
    expect(workerState.capturedWorkers[4]?.queueName).toBe("postPublish")
    expect(workerState.capturedWorkers[5]?.queueName).toBe(
      "temporaryFileDelivery",
    )
  })

  test("hosts the webhookDelivery consumer inside this process, at its own concurrency", () => {
    const worker = workerState.capturedWorkers.find(
      (w) => w.queueName === "webhookDelivery",
    )

    expect(worker?.queueName).toBe("webhookDelivery")
    expect(worker?.options.concurrency).toBe(20)
  })

  test("hands every webhookDelivery job to the delivery dispatcher, outside the owner guard (a blocked owner's row must still settle)", async () => {
    const job = { data: { type: "deliver", data: { id: "9" } } }

    await workerState.capturedWorkers
      .find((w) => w.queueName === "webhookDelivery")
      ?.processor(job)

    expect(workerState.processWebhookDeliveryJob).toHaveBeenCalledWith(job)
    expect(workerState.withBlockedOwnerGuard).not.toHaveBeenCalled()
  })

  test("the temporaryFileDelivery Worker is small and carries the global per-minute limiter", () => {
    const worker = workerState.capturedWorkers[5]

    expect(worker?.options.concurrency).toBe(2)
    expect(worker?.options.limiter).toEqual({ max: 30, duration: 60_000 })
  })

  test("routes a temporaryFileDelivery job to its handler", async () => {
    const job = { data: { type: "upload", data: { workspaceId: "ws-9" } } }

    await workerState.capturedWorkers[5]?.processor(job)

    expect(workerState.processTemporaryFileDeliveryJob).toHaveBeenCalledWith(
      job,
    )
  })

  test("the contactInfoCapture Worker is small and rate limited", () => {
    const worker = workerState.capturedWorkers[3]

    expect(worker?.options.concurrency).toBe(2)
    expect(worker?.options.limiter).toEqual({ max: 20, duration: 1000 })
  })

  test("routes a contactInfoCapture job to its handler behind the owner guard", async () => {
    const data = { workspaceId: "ws-9", messageId: "m-9" }

    await workerState.capturedWorkers[3]?.processor({
      data: { type: "capture", data },
    })

    expect(workerState.processContactInfoCapture).toHaveBeenCalledWith(data)
    expect(workerState.withBlockedOwnerGuard).toHaveBeenCalledWith(
      "ws-9",
      expect.any(Function),
    )
  })

  test("a blocked owner skips the contactInfoCapture job without throwing", async () => {
    workerState.withBlockedOwnerGuard.mockImplementationOnce(
      async () => undefined,
    )

    await expect(
      workerState.capturedWorkers[3]?.processor({
        data: { type: "capture", data: { workspaceId: "ws-9" } },
      }),
    ).resolves.toBeUndefined()
    expect(workerState.processContactInfoCapture).not.toHaveBeenCalled()
  })

  test("the adsAttribution Worker is rate limited and runs its jobs behind the owner guard", async () => {
    const worker = workerState.capturedWorkers[6]
    const data = { type: "message", data: { workspaceId: "ws-9" } }

    expect(worker?.queueName).toBe("adsAttribution")
    expect(worker?.options.concurrency).toBe(4)
    expect(worker?.options.limiter).toEqual({ max: 100, duration: 1000 })

    await worker?.processor({ data })

    expect(workerState.processAdsAttributionJob).toHaveBeenCalledWith(data)
    expect(workerState.withBlockedOwnerGuard).toHaveBeenCalledWith(
      "ws-9",
      expect.any(Function),
    )
  })

  test("the adsSync Worker runs a few jobs at once behind the owner guard", async () => {
    const worker = workerState.capturedWorkers.find(
      (entry) => entry.queueName === "adsSync",
    )
    const data = {
      type: "inventory",
      data: { workspaceId: "ws-5", advertisingAccountId: "acc-1" },
    }

    expect(worker?.options.concurrency).toBe(2)

    await worker?.processor({ data })

    expect(workerState.withBlockedOwnerGuard).toHaveBeenCalledWith(
      "ws-5",
      expect.any(Function),
    )
  })

  test("the adsCreate Worker runs a few requests at once behind the owner guard", async () => {
    const worker = workerState.capturedWorkers.find(
      (entry) => entry.queueName === "adsCreate",
    )
    const data = {
      type: "run",
      data: { workspaceId: "ws-6", requestId: "req-1", dispatchCount: 1 },
    }

    expect(worker?.options.concurrency).toBe(2)

    await worker?.processor({ data })

    expect(workerState.withBlockedOwnerGuard).toHaveBeenCalledWith(
      "ws-6",
      expect.any(Function),
    )
  })

  test("the profileSnapshot Worker is serial and carries the PROFILE_SNAPSHOT_JOBS_PER_SECOND limiter", () => {
    const [, snapshotWorker] = workerState.capturedWorkers

    expect(snapshotWorker?.options.concurrency).toBe(1)
    expect(snapshotWorker?.options.limiter).toEqual({ max: 5, duration: 1000 })
  })

  test("routes a profileSnapshot job to the capture handler behind the owner guard", async () => {
    const [, snapshotWorker] = workerState.capturedWorkers
    const data = {
      contactInboxId: "ci-7",
      inboxId: "inbox-7",
      workspaceId: "ws-7",
    }

    await snapshotWorker?.processor({ data: { type: "capture", data } })

    expect(workerState.captureContactProfileSnapshot).toHaveBeenCalledWith(data)
    expect(workerState.withBlockedOwnerGuard).toHaveBeenCalledWith(
      "ws-7",
      expect.any(Function),
    )
  })

  test("skips the capture when the owner guard blocks the workspace", async () => {
    workerState.withBlockedOwnerGuard.mockImplementationOnce(
      async () => undefined,
    )
    const [, snapshotWorker] = workerState.capturedWorkers

    await snapshotWorker?.processor({
      data: {
        type: "capture",
        data: {
          contactInboxId: "ci-8",
          inboxId: "inbox-8",
          workspaceId: "ws-8",
        },
      },
    })

    expect(workerState.captureContactProfileSnapshot).not.toHaveBeenCalled()
  })

  test("shutdown closes every Worker", async () => {
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never)
    workerState.workerClose.mockClear()

    process.emit("SIGTERM")
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledWith(0)
    })
    expect(workerState.workerClose).toHaveBeenCalledTimes(10)
    exit.mockRestore()
  })

  test("routes coexistAttachmentDownload to its handler with the job payload", async () => {
    const [worker] = workerState.capturedWorkers
    const data = {
      attachmentId: "att-1",
      workspaceId: "ws-1",
      channel: "messenger",
      integrationId: "int-1",
    }

    const job = {
      attemptsMade: 2,
      data: { type: "coexistAttachmentDownload", data },
      opts: { attempts: 5 },
    }
    await worker?.processor(job)

    expect(workerState.coexistAttachmentDownload).toHaveBeenCalledWith(
      job,
      data,
    )
    expect(workerState.updateContactAvatar).not.toHaveBeenCalled()
    expect(workerState.withBlockedOwnerGuard).toHaveBeenCalledWith(
      "ws-1",
      expect.any(Function),
    )
  })

  test("routes updateContactAvatar to its handler with the job payload", async () => {
    const [worker] = workerState.capturedWorkers
    const data = {
      workspaceId: "ws-2",
      contactInboxId: "ci-2",
      sourceId: "src-2",
    }

    await worker?.processor({
      data: { type: "updateContactAvatar", data },
    })

    expect(workerState.updateContactAvatar).toHaveBeenCalledWith(data)
    expect(workerState.coexistAttachmentDownload).not.toHaveBeenCalled()
    expect(workerState.withBlockedOwnerGuard).toHaveBeenCalledWith(
      "ws-2",
      expect.any(Function),
    )
  })

  test("routes replayMissedComment to receiveComment behind the owner guard", async () => {
    const [worker] = workerState.capturedWorkers
    const data = {
      workspaceId: "ws-5",
      integrationType: "messenger",
      integrationIdentifier: "page-5",
      commentData: {
        commentId: "c-5",
        postId: "page-5_story",
        fromId: "user-5",
        createdTime: 1,
      },
      replay: { automationId: "automation-5" },
    }

    await worker?.processor({ data: { type: "replayMissedComment", data } })

    expect(workerState.receiveComment).toHaveBeenCalledWith(data)
    expect(workerState.withBlockedOwnerGuard).toHaveBeenCalledWith(
      "ws-5",
      expect.any(Function),
    )
  })

  describe("bookkeeping ingress routed from the integration queue", () => {
    const statusData = {
      integrationType: "whatsapp",
      integrationIdentifier: "phone-1",
      payload: { messageId: "wamid.1", status: "read", timestamp: "1" },
    }
    const readData = {
      integrationType: "messenger",
      integrationIdentifier: "page-1",
      sourceConversationId: "psid-1",
      payload: {},
    }
    const echoData = {
      integrationType: "zalo",
      integrationIdentifier: "oa-1",
      payload: {},
    }

    test("routes messageStatus to handleMessageStatus, resolving the workspace through its integration", async () => {
      const [worker] = workerState.capturedWorkers
      const job = {
        id: "wa-status-1",
        data: { type: "messageStatus", data: statusData },
      }

      await worker?.processor(job)

      expect(workerState.resolveWorkspaceId).toHaveBeenCalledWith(statusData)
      expect(workerState.withBlockedOwnerGuard).toHaveBeenCalledWith(
        "ws-resolved",
        expect.any(Function),
      )
      expect(workerState.handleMessageStatus).toHaveBeenCalledWith(
        statusData,
        job,
      )
    })

    test("routes contactMarkAsRead to contactMarkAsRead", async () => {
      const [worker] = workerState.capturedWorkers

      await worker?.processor({
        data: { type: "contactMarkAsRead", data: readData },
      })

      expect(workerState.contactMarkAsRead).toHaveBeenCalledWith(readData)
      expect(workerState.handleMessageStatus).not.toHaveBeenCalled()
    })

    test("routes incomingMessageEcho to processIncomingMessage under the lock-contention deferral", async () => {
      const [worker] = workerState.capturedWorkers
      const job = {
        id: "echo-1",
        data: { type: "incomingMessageEcho", data: echoData },
      }

      await (worker?.processor as (j: unknown, t?: string) => Promise<unknown>)(
        job,
        "lock-token",
      )

      expect(workerState.deferOnLockContention).toHaveBeenCalledWith(
        job,
        "lock-token",
        expect.any(Function),
      )
      expect(workerState.processIncomingMessage).toHaveBeenCalledWith(echoData)
    })

    test("a blocked owner skips the job with a bare return", async () => {
      workerState.withBlockedOwnerGuard.mockImplementationOnce(
        async () => undefined,
      )
      const [worker] = workerState.capturedWorkers

      await worker?.processor({
        data: { type: "messageStatus", data: statusData },
      })

      expect(workerState.handleMessageStatus).not.toHaveBeenCalled()
    })

    test("an unresolvable workspace fails open: the job still runs", async () => {
      workerState.resolveWorkspaceId.mockResolvedValueOnce(undefined)
      const [worker] = workerState.capturedWorkers

      await worker?.processor({
        data: { type: "messageStatus", data: statusData },
      })

      expect(workerState.withBlockedOwnerGuard).toHaveBeenCalledWith(
        undefined,
        expect.any(Function),
      )
      expect(workerState.handleMessageStatus).toHaveBeenCalled()
    })

    test("a lost lock race is not retried by the status handler itself", async () => {
      const [worker] = workerState.capturedWorkers
      await worker?.processor({
        data: { type: "contactMarkAsRead", data: readData },
      })

      expect(workerState.deferOnLockContention).not.toHaveBeenCalled()
    })
  })

  describe("missed-comment replay count-down", () => {
    const replayData = {
      workspaceId: "ws-6",
      integrationType: "messenger",
      integrationIdentifier: "page-6",
      commentData: {
        commentId: "c-6",
        postId: "page-6_story",
        fromId: "user-6",
        createdTime: 1,
      },
      replay: { automationId: "automation-6" },
    }

    test("counts down after a replay runs", async () => {
      const [worker] = workerState.capturedWorkers
      await worker?.processor({
        data: { type: "replayMissedComment", data: replayData },
      })

      expect(workerState.finishMissedCommentReplay).toHaveBeenCalledWith(
        "automation-6",
      )
    })

    test("counts down and still fails the job when the replay throws", async () => {
      workerState.receiveComment.mockRejectedValueOnce(new Error("graph down"))
      const [worker] = workerState.capturedWorkers

      await expect(
        worker?.processor({
          data: { type: "replayMissedComment", data: replayData },
        }),
      ).rejects.toThrow("graph down")
      expect(workerState.finishMissedCommentReplay).toHaveBeenCalledWith(
        "automation-6",
      )
    })

    test("counts down when the owner guard skips the replay", async () => {
      workerState.withBlockedOwnerGuard.mockImplementationOnce(
        async () => undefined,
      )
      const [worker] = workerState.capturedWorkers

      await worker?.processor({
        data: { type: "replayMissedComment", data: replayData },
      })

      expect(workerState.receiveComment).not.toHaveBeenCalled()
      expect(workerState.finishMissedCommentReplay).toHaveBeenCalledWith(
        "automation-6",
      )
    })

    test("a failed count-down does not fail a replay that succeeded", async () => {
      workerState.finishMissedCommentReplay.mockRejectedValueOnce(
        new Error("redis down"),
      )
      const [worker] = workerState.capturedWorkers

      await expect(
        worker?.processor({
          data: { type: "replayMissedComment", data: replayData },
        }),
      ).resolves.toBeUndefined()
    })

    test("other low jobs never count down", async () => {
      const [worker] = workerState.capturedWorkers
      await worker?.processor({
        data: {
          type: "updateContactAvatar",
          data: { workspaceId: "ws-7", contactInboxId: "ci", sourceId: "s" },
        },
      })

      expect(workerState.finishMissedCommentReplay).not.toHaveBeenCalled()
    })
  })

  test("a frozen workspace short-circuits before any handler runs", async () => {
    workerState.withBlockedOwnerGuard.mockImplementationOnce(
      async () => undefined,
    )
    const [worker] = workerState.capturedWorkers

    await worker?.processor({
      data: {
        type: "coexistAttachmentDownload",
        data: {
          attachmentId: "att-3",
          workspaceId: "ws-3",
          channel: "whatsapp",
          integrationId: "int-3",
        },
      },
    })

    expect(workerState.coexistAttachmentDownload).not.toHaveBeenCalled()
  })

  test("an unknown action is a no-op — no handler is invoked", async () => {
    const [worker] = workerState.capturedWorkers

    await worker?.processor({
      data: { type: "somethingElse", data: { workspaceId: "ws-4" } },
    })

    expect(workerState.coexistAttachmentDownload).not.toHaveBeenCalled()
    expect(workerState.updateContactAvatar).not.toHaveBeenCalled()
  })
})
