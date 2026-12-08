import { getAuditActor } from "@chatbotx.io/business/audit"
import type {
  DefaultJobData,
  TemplateJobData,
} from "@chatbotx.io/worker-config"
import { beforeEach, describe, expect, test, vi } from "vitest"

type DefaultWorkerJob = {
  attemptsMade: number
  data: DefaultJobData
  id: string
  name: string
}

type DefaultWorkerProcessor = (job: DefaultWorkerJob) => Promise<void>

type TemplateWorkerProcessor = (job: {
  attemptsMade: number
  data: TemplateJobData
  id: string
  name: string
}) => Promise<void>

const workerState = vi.hoisted(() => ({
  runImport: vi.fn(),
  defaultQueueAdd: vi.fn(),
  checkMetaCatalogSync: vi.fn(),
  exportChannelPostComments: vi.fn(),
  failBlockedChannelPostExport: vi.fn(),
  handleBulkTagContacts: vi.fn(),
  isBlockedWorkspace: vi.fn(),
  importMetaCatalogProducts: vi.fn(),
  loggerError: vi.fn(),
  loggerInfo: vi.fn(),
  loggerWarn: vi.fn(),
  processor: undefined as DefaultWorkerProcessor | undefined,
  templateProcessor: undefined as TemplateWorkerProcessor | undefined,
  templateConcurrency: undefined as number | undefined,
  exportProcessor: undefined as TemplateWorkerProcessor | undefined,
  exportConcurrency: undefined as number | undefined,
  installTemplate: vi.fn(),
  failBlockedTemplateInstall: vi.fn(),
  syncTemplateInstallation: vi.fn(),
  skipBlockedTemplateSync: vi.fn(),
  uninstallTemplate: vi.fn(),
  skipBlockedTemplateUninstall: vi.fn(),
  fanOutTemplateUpdate: vi.fn(),
  resolveWorkspaceId: vi.fn(),
  retryRealtimeMemberRevoke: vi.fn(),
  cleanupExternalAgentConnector: vi.fn(),
  refreshMetaRoutingRoles: vi.fn(),
  clearMetaInferredOwnerLabels: vi.fn(),
  sendAppointmentReminder: vi.fn(),
  submitMetaCatalogSync: vi.fn(),
  syncWelcomeMessageFlows: vi.fn(),
  deleteWelcomeMessageFlows: vi.fn(),
  processPipelineStageBulk: vi.fn(),
  releasePipelineStageBulkClaim: vi.fn(),
  workerClose: vi.fn(async () => undefined),
  workerOn: vi.fn(),
}))

vi.mock("bullmq", () => {
  class WorkerMock {
    close = workerState.workerClose
    on = workerState.workerOn

    constructor(
      queueName: unknown,
      processor: DefaultWorkerProcessor,
      options: { concurrency?: number },
    ) {
      // The default process hosts two workers: keep each one's processor.
      if (queueName === "template") {
        workerState.templateProcessor =
          processor as unknown as TemplateWorkerProcessor
        workerState.templateConcurrency = options.concurrency
        return
      }
      if (queueName === "channelPostExport") {
        workerState.exportProcessor =
          processor as unknown as TemplateWorkerProcessor
        workerState.exportConcurrency = options.concurrency
        return
      }
      workerState.processor = processor
    }
  }

  return {
    Worker: WorkerMock,
    // Instantiated at module scope by worker-config's queue setup; not
    // exercised by this unit test beyond needing to construct successfully.
    Queue: class Queue {
      add() {
        return Promise.resolve()
      }
    },
  }
})

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
  return {
    ...actual,
    DefaultJobAction: {
      bulkTagContacts: "bulkTagContacts",
      exportContacts: "exportContacts",
      checkMetaCatalogSync: "checkMetaCatalogSync",
      importMetaCatalogProducts: "importMetaCatalogProducts",
      runImport: "runImport",
      sendAuditLog: "sendAuditLog",
      sendAppointmentReminder: "sendAppointmentReminder",
      syncExternalCalendarEvent: "syncExternalCalendarEvent",
      syncChannelLabels: "syncChannelLabels",
      syncTag: "syncTag",
      submitMetaCatalogSync: "submitMetaCatalogSync",
      syncWelcomeMessageFlows: "syncWelcomeMessageFlows",
      deleteWelcomeMessageFlows: "deleteWelcomeMessageFlows",
      retryRealtimeMemberRevoke: "retryRealtimeMemberRevoke",
      processPipelineStageBulk: "processPipelineStageBulk",
      externalAgentConnectorCleanup: "externalAgentConnectorCleanup",
      metaRoutingRefresh: "metaRoutingRefresh",
      metaClearInferredOwnerLabels: "metaClearInferredOwnerLabels",
    },
    defaultQueue: {
      add: (...args: unknown[]) => workerState.defaultQueueAdd(...args),
    },
    defaultWorkerOptions: {},
    getRedisConnection: () => ({}),
    getQueueConnection: () => ({}),
    queueNames: {
      enum: {
        channelPostExport: "channelPostExport",
        default: "default",
        template: "template",
      },
    },
  }
})

vi.mock("../src/default/handlers/pipeline-stage-bulk", () => ({
  processPipelineStageBulk: workerState.processPipelineStageBulk,
  releasePipelineStageBulkClaim: workerState.releasePipelineStageBulkClaim,
}))

vi.mock("../src/lib/is-blocked-workspace", () => ({
  isBlockedWorkspace: (workspaceId: string | undefined) =>
    workerState.isBlockedWorkspace(workspaceId),
}))

vi.mock("../src/lib/resolve-workspace-id", () => ({
  resolveWorkspaceId: (data: unknown) => workerState.resolveWorkspaceId(data),
}))

vi.mock("../src/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    error: (...args: unknown[]) => workerState.loggerError(...args),
    info: (...args: unknown[]) => workerState.loggerInfo(...args),
    warn: (...args: unknown[]) => workerState.loggerWarn(...args),
  },
}))

vi.mock("../src/default/handlers/bulk-tag-contacts", () => ({
  handleBulkTagContacts: (...args: unknown[]) =>
    workerState.handleBulkTagContacts(...args),
}))

vi.mock("../src/default/handlers/export-channel-post-comments", () => ({
  exportChannelPostComments: workerState.exportChannelPostComments,
  failBlockedChannelPostExport: workerState.failBlockedChannelPostExport,
}))

vi.mock("../src/default/handlers/export-contacts", () => ({
  loopableExportContacts: vi.fn(),
}))

vi.mock("../src/default/handlers/run-import", () => ({
  runImport: (...args: unknown[]) => workerState.runImport(...args),
}))

vi.mock("../src/default/handlers/meta-catalog/check", () => ({
  checkMetaCatalogSync: (...args: unknown[]) =>
    workerState.checkMetaCatalogSync(...args),
}))

vi.mock("../src/default/handlers/meta-catalog/import-products", () => ({
  importMetaCatalogProducts: (...args: unknown[]) =>
    workerState.importMetaCatalogProducts(...args),
}))

vi.mock("../src/default/handlers/meta-catalog/submit", () => ({
  submitMetaCatalogSync: (...args: unknown[]) =>
    workerState.submitMetaCatalogSync(...args),
}))

vi.mock("../src/default/handlers/send-audit-log", () => ({
  sendAuditLog: vi.fn(),
}))

vi.mock("../src/default/handlers/send-appointment-reminder", () => ({
  sendAppointmentReminder: (...args: unknown[]) =>
    workerState.sendAppointmentReminder(...args),
}))

vi.mock("../src/default/handlers/sync-external-calendar-event", () => ({
  syncExternalCalendarEvent: vi.fn(),
}))

vi.mock("../src/default/handlers/sync-channel-labels", () => ({
  handleSyncChannelLabels: vi.fn(),
}))

vi.mock("../src/default/handlers/sync-tag", () => ({
  handleSyncTag: vi.fn(),
}))

vi.mock("../src/default/handlers/retry-realtime-member-revoke", () => ({
  retryRealtimeMemberRevoke: workerState.retryRealtimeMemberRevoke,
}))
vi.mock("../src/default/handlers/external-agent-connector-cleanup", () => ({
  cleanupExternalAgentConnector: workerState.cleanupExternalAgentConnector,
}))
vi.mock("../src/default/handlers/meta-business-agent-routing", () => ({
  refreshMetaRoutingRoles: workerState.refreshMetaRoutingRoles,
  clearMetaInferredOwnerLabels: workerState.clearMetaInferredOwnerLabels,
}))
vi.mock("../src/default/handlers/welcome-message-flows", () => ({
  syncWelcomeMessageFlows: workerState.syncWelcomeMessageFlows,
  deleteWelcomeMessageFlows: workerState.deleteWelcomeMessageFlows,
}))

vi.mock("../src/default/handlers/install-template", () => ({
  installTemplate: workerState.installTemplate,
  failBlockedTemplateInstall: workerState.failBlockedTemplateInstall,
}))
vi.mock("../src/default/handlers/sync-template-installation", () => ({
  syncTemplateInstallation: workerState.syncTemplateInstallation,
  skipBlockedTemplateSync: workerState.skipBlockedTemplateSync,
}))
vi.mock("../src/default/handlers/uninstall-template", () => ({
  uninstallTemplate: workerState.uninstallTemplate,
  skipBlockedTemplateUninstall: workerState.skipBlockedTemplateUninstall,
}))
vi.mock("../src/default/handlers/fan-out-template-update", () => ({
  fanOutTemplateUpdate: workerState.fanOutTemplateUpdate,
}))

await import("../src/default/worker")

const buildBulkTagContactsJob = (): DefaultJobData => ({
  type: "bulkTagContacts",
  data: {
    broadcastId: "broadcast-1",
    eventType: "message:sent",
    excludedContactIds: [],
    requestedUserId: "user-1",
    source: "broadcast",
    tagIds: ["tag-1"],
    workspaceId: "workspace-1",
  },
})

type FailedListener = (
  job: { data: DefaultJobData; id: string } | undefined,
  err: Error,
) => Promise<void> | void

// Captured at module scope: `clearMocks: true` in the shared vitest config
// wipes `workerOn.mock.calls` before each test, and the worker registers its
// listeners once at import time.
const failedListener = workerState.workerOn.mock.calls.find(
  ([event]) => event === "failed",
)?.[1] as FailedListener | undefined

const triggerFailed = async (
  job: { data: DefaultJobData; id: string } | undefined,
  err: Error,
): Promise<void> => {
  if (!failedListener) {
    throw new Error("Default worker never registered a `failed` listener")
  }
  await failedListener(job, err)
}

const processDefaultJob = async (
  data: DefaultJobData,
  attemptsMade = 0,
  attempts = 8,
): Promise<void> => {
  if (!workerState.processor) {
    throw new Error("Default worker processor was not captured")
  }

  await workerState.processor({
    attemptsMade,
    data,
    id: "job-1",
    name: data.type,
    opts: { attempts },
  })
}

beforeEach(() => {
  workerState.defaultQueueAdd.mockReset()
  workerState.checkMetaCatalogSync.mockReset()
  workerState.handleBulkTagContacts.mockReset()
  workerState.isBlockedWorkspace.mockReset()
  workerState.importMetaCatalogProducts.mockReset()
  workerState.loggerError.mockReset()
  workerState.loggerInfo.mockReset()
  workerState.loggerWarn.mockReset()
  workerState.resolveWorkspaceId.mockReset()
  workerState.retryRealtimeMemberRevoke.mockReset()
  workerState.cleanupExternalAgentConnector.mockReset()
  workerState.refreshMetaRoutingRoles.mockReset()
  workerState.clearMetaInferredOwnerLabels.mockReset()
  workerState.sendAppointmentReminder.mockReset()
  workerState.submitMetaCatalogSync.mockReset()
  workerState.syncWelcomeMessageFlows.mockReset()
  workerState.deleteWelcomeMessageFlows.mockReset()
  workerState.processPipelineStageBulk.mockReset()
  workerState.releasePipelineStageBulkClaim.mockReset()
  workerState.resolveWorkspaceId.mockResolvedValue("workspace-1")
  workerState.isBlockedWorkspace.mockResolvedValue(false)
})

describe("default worker", () => {
  test("skips bulk tag contact jobs for frozen workspaces", async () => {
    workerState.isBlockedWorkspace.mockResolvedValue(true)

    const jobData = buildBulkTagContactsJob()
    await processDefaultJob(jobData)

    expect(workerState.resolveWorkspaceId).toHaveBeenCalledWith(jobData.data)
    expect(workerState.isBlockedWorkspace).toHaveBeenCalledWith("workspace-1")
    expect(workerState.handleBulkTagContacts).not.toHaveBeenCalled()
  })

  test("runs bulk tag contact jobs for active workspaces", async () => {
    const jobData = buildBulkTagContactsJob()

    await processDefaultJob(jobData, 2)

    expect(workerState.resolveWorkspaceId).toHaveBeenCalledWith(jobData.data)
    expect(workerState.isBlockedWorkspace).toHaveBeenCalledWith("workspace-1")
    expect(workerState.handleBulkTagContacts).toHaveBeenCalledWith(
      jobData.data,
      { attemptsMade: 2 },
    )
  })

  test.each([
    "submitMetaCatalogSync",
    "checkMetaCatalogSync",
    "importMetaCatalogProducts",
  ] as const)("skips %s jobs for frozen workspaces", async (type) => {
    workerState.isBlockedWorkspace.mockResolvedValue(true)
    const jobData = {
      type,
      data: {
        workspaceId: "workspace-1",
        runId: "run-1",
        integrationMetaCatalogId: "connection-1",
        ...(type === "checkMetaCatalogSync" ? { attempt: 0 } : {}),
      },
    } as DefaultJobData

    await processDefaultJob(jobData)

    expect(workerState.resolveWorkspaceId).toHaveBeenCalledWith(jobData.data)
    expect(workerState.isBlockedWorkspace).toHaveBeenCalledWith("workspace-1")
    expect(workerState.submitMetaCatalogSync).not.toHaveBeenCalled()
    expect(workerState.checkMetaCatalogSync).not.toHaveBeenCalled()
    expect(workerState.importMetaCatalogProducts).not.toHaveBeenCalled()
  })

  test("runs appointment reminder jobs through the default worker", async () => {
    const jobData = {
      type: "sendAppointmentReminder",
      data: {
        workspaceId: "workspace-1",
        appointmentId: "appointment-1",
        reminderDispatchId: "dispatch-1",
        reminderConfigId: "reminder-1",
      },
    } as DefaultJobData

    await processDefaultJob(jobData)

    expect(workerState.resolveWorkspaceId).toHaveBeenCalledWith(jobData.data)
    expect(workerState.isBlockedWorkspace).toHaveBeenCalledWith("workspace-1")
    expect(workerState.sendAppointmentReminder).toHaveBeenCalledWith(
      jobData.data,
    )
  })

  test("retries failed realtime member revocations through the default worker", async () => {
    const jobData: DefaultJobData = {
      type: "retryRealtimeMemberRevoke",
      data: {
        reason: "deleted",
        revokedAtMs: 1000,
        userId: "user-1",
        workspaceId: "workspace-1",
      },
    }

    await processDefaultJob(jobData)

    expect(workerState.retryRealtimeMemberRevoke).toHaveBeenCalledWith(
      jobData.data,
    )
  })

  test("routes the external agent connector cleanup to its handler (which resolves the workspace itself)", async () => {
    const jobData: DefaultJobData = {
      type: "externalAgentConnectorCleanup",
      data: { connectorId: "connector-1", attemptRevision: 2 },
    }

    await processDefaultJob(jobData)

    expect(workerState.cleanupExternalAgentConnector).toHaveBeenCalledWith(
      jobData.data,
    )
  })

  describe("import runs", () => {
    const importJob: DefaultJobData = {
      type: "runImport",
      data: { importId: "import-1" },
    }

    test("runs the import for an active workspace", async () => {
      await processDefaultJob(importJob)

      expect(workerState.runImport).toHaveBeenCalledExactlyOnceWith(
        importJob.data,
      )
    })

    test("is a bare return for a blocked owner: no run, no retry", async () => {
      workerState.isBlockedWorkspace.mockResolvedValue(true)

      await expect(processDefaultJob(importJob)).resolves.toBeUndefined()

      expect(workerState.runImport).not.toHaveBeenCalled()
    })
  })

  describe("Meta Business Agent routing jobs", () => {
    const routingRefresh: DefaultJobData = {
      type: "metaRoutingRefresh",
      data: { workspaceId: "workspace-1", inboxId: "inbox-1" },
    }
    const labelClear: DefaultJobData = {
      type: "metaClearInferredOwnerLabels",
      data: { workspaceId: "workspace-1", inboxId: "inbox-1" },
    }

    test.each([
      ["the routing refresh", routingRefresh, "refreshMetaRoutingRoles"],
      ["the inferred-label clear", labelClear, "clearMetaInferredOwnerLabels"],
    ] as const)("routes %s to its handler with the job's data", async (_label, job, handler) => {
      await processDefaultJob(job)

      expect(workerState[handler]).toHaveBeenCalledExactlyOnceWith(job.data)
    })

    test.each([
      ["the routing refresh", routingRefresh, "refreshMetaRoutingRoles"],
      ["the inferred-label clear", labelClear, "clearMetaInferredOwnerLabels"],
    ] as const)("%s is a bare return for a blocked workspace: no call, no retry", async (_label, job, handler) => {
      workerState.isBlockedWorkspace.mockResolvedValue(true)

      await expect(processDefaultJob(job)).resolves.toBeUndefined()

      expect(workerState[handler]).not.toHaveBeenCalled()
    })

    test("a failed refresh rethrows so BullMQ retries it", async () => {
      workerState.refreshMetaRoutingRoles.mockRejectedValue(
        new Error("meta down"),
      )

      await expect(processDefaultJob(routingRefresh)).rejects.toThrow(
        "meta down",
      )
    })
  })

  test("skips member revocations for blocked workspaces", async () => {
    workerState.isBlockedWorkspace.mockResolvedValue(true)
    const jobData: DefaultJobData = {
      type: "retryRealtimeMemberRevoke",
      data: {
        reason: "deleted",
        revokedAtMs: 1000,
        userId: "user-1",
        workspaceId: "workspace-1",
      },
    }

    await processDefaultJob(jobData)

    expect(workerState.isBlockedWorkspace).toHaveBeenCalledWith("workspace-1")
    expect(workerState.retryRealtimeMemberRevoke).not.toHaveBeenCalled()
  })

  test("logs a durable signal when the final revoke retry fails", async () => {
    const error = new Error("Redis unavailable")
    workerState.retryRealtimeMemberRevoke.mockRejectedValueOnce(error)
    const jobData: DefaultJobData = {
      type: "retryRealtimeMemberRevoke",
      data: {
        reason: "deleted",
        revokedAtMs: 1000,
        userId: "user-1",
        workspaceId: "workspace-1",
      },
    }

    await expect(processDefaultJob(jobData, 7)).rejects.toThrow(error)

    expect(workerState.loggerError).toHaveBeenCalledWith(
      { err: error, userId: "user-1", workspaceId: "workspace-1" },
      "Realtime member connection revoke retry exhausted",
    )
  })

  test("populates the audit actor with the resolved workspace and job source", async () => {
    let capturedActor: ReturnType<typeof getAuditActor>
    workerState.handleBulkTagContacts.mockImplementationOnce(() => {
      capturedActor = getAuditActor()
    })

    await processDefaultJob(buildBulkTagContactsJob())

    expect(capturedActor).toEqual(
      expect.objectContaining({
        workspaceId: "workspace-1",
        source: "default:bulkTagContacts",
      }),
    )
  })

  test("logs a failed job without recording a provider error", async () => {
    // The catch-all does not record to ErrorLog: most default-queue jobs make
    // no third-party calls, so a generic row would pollute a table that means
    // "a third party failed". The six third-party jobs log explicitly instead.
    const err = new Error("fetch failed")

    // `bulkTagContacts` deliberately: it carries a `workspaceId`, which is
    // exactly the condition the removed catch-all used to gate its write on.
    await triggerFailed({ id: "job-1", data: buildBulkTagContactsJob() }, err)

    expect(workerState.loggerError).toHaveBeenCalled()
    // The error-log write now rides its own event bus, so the catch-all must
    // not enqueue anything at all on the default queue.
    expect(workerState.defaultQueueAdd).not.toHaveBeenCalled()
  })
})

describe("default worker — welcome message flows", () => {
  const syncJob: DefaultJobData = {
    type: "syncWelcomeMessageFlows",
    data: { workspaceId: "workspace-1", flowId: "flow-1", reason: "publish" },
  }
  const deleteJob: DefaultJobData = {
    type: "deleteWelcomeMessageFlows",
    data: { workspaceId: "workspace-1", flowIds: ["flow-1"] },
  }

  test("dispatches sync and delete jobs for active workspaces", async () => {
    await processDefaultJob(syncJob)
    await processDefaultJob(deleteJob)

    expect(workerState.syncWelcomeMessageFlows).toHaveBeenCalledWith(
      syncJob.data,
    )
    expect(workerState.deleteWelcomeMessageFlows).toHaveBeenCalledWith(
      deleteJob.data,
    )
  })

  test("skips both jobs for blocked workspaces", async () => {
    workerState.isBlockedWorkspace.mockResolvedValue(true)

    await processDefaultJob(syncJob)
    await processDefaultJob(deleteJob)

    expect(workerState.syncWelcomeMessageFlows).not.toHaveBeenCalled()
    expect(workerState.deleteWelcomeMessageFlows).not.toHaveBeenCalled()
  })
})

describe("pipeline stage bulk jobs", () => {
  const job: DefaultJobData = {
    type: "processPipelineStageBulk",
    data: {
      workspaceId: "workspace-1",
      pipelineId: "2",
      stageId: "3",
      bulkJobId: "pipeline-stage-bulk-3-1",
      moveItemsToStageId: null,
      actorUserId: null,
    },
  }

  test("runs the queued stage removal for active workspaces", async () => {
    await processDefaultJob(job)

    expect(workerState.isBlockedWorkspace).toHaveBeenCalledWith("workspace-1")
    expect(workerState.processPipelineStageBulk).toHaveBeenCalledWith(job.data)
    expect(workerState.releasePipelineStageBulkClaim).not.toHaveBeenCalled()
  })

  test("a blocked owner skips the job and releases its claim on the stage", async () => {
    workerState.isBlockedWorkspace.mockResolvedValue(true)

    await processDefaultJob(job)

    expect(workerState.processPipelineStageBulk).not.toHaveBeenCalled()
    expect(workerState.releasePipelineStageBulkClaim).toHaveBeenCalledWith(
      job.data,
    )
  })
})

describe("channel post comment export", () => {
  const processExportJob = async (data: unknown): Promise<void> => {
    if (!workerState.exportProcessor) {
      throw new Error("Export worker processor was not captured")
    }
    await workerState.exportProcessor({ data } as never)
  }

  const job = {
    type: "exportChannelPostComments" as const,
    data: {
      canViewEmailAndPhone: true,
      fileId: "file-1",
      kind: "comments",
      outputPath: "workspaces/workspace-1/exports/channel-posts/c.csv",
      postIds: ["p1"],
      workspaceId: "workspace-1",
    },
  }

  test("runs on its own queue with a small bounded concurrency, not on the default worker", () => {
    expect(workerState.exportProcessor).toBeDefined()
    expect(workerState.exportConcurrency).toBe(10)
  })

  test("the default worker no longer takes the job", async () => {
    workerState.isBlockedWorkspace.mockResolvedValue(false)

    await processDefaultJob(job as unknown as DefaultJobData)

    expect(workerState.exportChannelPostComments).not.toHaveBeenCalled()
  })

  test("runs the export for an active owner", async () => {
    workerState.isBlockedWorkspace.mockResolvedValue(false)

    await processExportJob(job)

    expect(workerState.exportChannelPostComments).toHaveBeenCalledWith(job.data)
    expect(workerState.failBlockedChannelPostExport).not.toHaveBeenCalled()
  })

  test("the with-options action runs the same handler with its options and header row", async () => {
    workerState.isBlockedWorkspace.mockResolvedValue(false)
    const withOptions = {
      type: "exportChannelPostCommentsWithOptions" as const,
      data: {
        ...job.data,
        headerRow: ["Post"],
        options: { columns: ["post"], dedupe: "kindDefault" },
      },
    }

    await processExportJob(withOptions)

    expect(workerState.exportChannelPostComments).toHaveBeenCalledWith(
      withOptions.data,
    )
  })

  test("a blocked owner skips the with-options job too and settles its file", async () => {
    workerState.isBlockedWorkspace.mockResolvedValue(true)
    const data = {
      ...job.data,
      headerRow: ["Post"],
      options: { columns: ["post"], dedupe: "kindDefault" },
    }

    await processExportJob({
      type: "exportChannelPostCommentsWithOptions",
      data,
    })

    expect(workerState.exportChannelPostComments).not.toHaveBeenCalled()
    expect(workerState.failBlockedChannelPostExport).toHaveBeenCalledWith(data)
  })

  test("a blocked owner skips the job, settles the file and runs nothing", async () => {
    workerState.isBlockedWorkspace.mockResolvedValue(true)

    await processExportJob(job)

    expect(workerState.exportChannelPostComments).not.toHaveBeenCalled()
    expect(workerState.failBlockedChannelPostExport).toHaveBeenCalledWith(
      job.data,
    )
    expect(workerState.loggerWarn).toHaveBeenCalledTimes(1)
    expect(workerState.loggerWarn).toHaveBeenCalledWith(
      {
        fileId: job.data.fileId,
        reason: "failed",
        stage: "blockedOwner",
        workspaceId: job.data.workspaceId,
      },
      "channelPostExport: the owner is blocked, failing the export",
    )
  })
})

describe("template worker", () => {
  const processTemplateJob = async (data: TemplateJobData): Promise<void> => {
    if (!workerState.templateProcessor) {
      throw new Error("Template worker processor was not captured")
    }
    await workerState.templateProcessor({
      attemptsMade: 0,
      data,
      id: "job-1",
      name: data.type,
    })
  }

  test("runs off its own queue with its own bounded concurrency", () => {
    expect(workerState.templateProcessor).toBeDefined()
    expect(workerState.templateConcurrency).toBe(2)
  })

  test.each([
    [
      "installTemplate",
      { installationId: "i1", workspaceId: "workspace-1" },
      "installTemplate",
    ],
    [
      "syncTemplateInstallation",
      { syncId: "s1", workspaceId: "workspace-1" },
      "syncTemplateInstallation",
    ],
    [
      "uninstallTemplate",
      { installationId: "i1", workspaceId: "workspace-1", attempt: 1 },
      "uninstallTemplate",
    ],
    [
      "fanOutTemplateUpdate",
      { templateId: "t1", workspaceId: "workspace-1", version: 2 },
      "fanOutTemplateUpdate",
    ],
  ] as const)("routes %s to its handler", async (type, data, handler) => {
    await processTemplateJob({ type, data } as TemplateJobData)

    expect(workerState[handler]).toHaveBeenCalledTimes(1)
    expect(workerState.processor).toBeDefined()
  })

  test.each([
    ["installTemplate", "failBlockedTemplateInstall", "installTemplate"],
    [
      "syncTemplateInstallation",
      "skipBlockedTemplateSync",
      "syncTemplateInstallation",
    ],
    ["uninstallTemplate", "skipBlockedTemplateUninstall", "uninstallTemplate"],
  ] as const)("a blocked owner's %s leaves its pending set without running", async (type, onBlocked, handler) => {
    workerState.isBlockedWorkspace.mockResolvedValue(true)

    await processTemplateJob({
      type,
      data: {
        installationId: "i1",
        syncId: "s1",
        workspaceId: "workspace-1",
        attempt: 1,
      },
    } as TemplateJobData)

    expect(workerState[onBlocked]).toHaveBeenCalledTimes(1)
    expect(workerState[handler]).not.toHaveBeenCalled()
  })
})
