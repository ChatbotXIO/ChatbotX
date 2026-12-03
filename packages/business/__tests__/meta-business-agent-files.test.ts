import type { TemporaryFileModel } from "@chatbotx.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  createFakeGateway,
  INBOX_ID,
  metaFailure,
  TARGET,
  WORKSPACE_ID,
} from "./helpers/meta-business-agent"
import {
  createRedisModule,
  createRedisState,
  resetRedisState,
} from "./helpers/meta-business-agent-redis"
import { temporaryFileRow } from "./helpers/temporary-file"

const mocks = vi.hoisted(() => ({
  findInbox: vi.fn(),
  findIntegration: vi.fn(),
  transaction: vi.fn(),
  lockWorkspace: vi.fn(),
  repo: {
    insertAwaiting: vi.fn(),
    findById: vi.fn(),
    countUnfinished: vi.fn(),
    transition: vi.fn(),
    listByInbox: vi.fn(),
    findByExternalId: vi.fn(),
    markRemoved: vi.fn(),
    markStorageDeleted: vi.fn(),
    scheduleStorageCleanup: vi.fn(),
  },
  getPresignedUpload: vi.fn(),
  headObject: vi.fn(),
  deleteObject: vi.fn(),
}))
const redis = createRedisState()

vi.mock("@chatbotx.io/redis", () => createRedisModule(redis))
vi.mock("../src/inbox/service", () => ({
  inboxService: { find: mocks.findInbox },
}))
vi.mock("../src/integration-whatsapp/service", () => ({
  integrationWhatsappService: {
    findByInboxIdForWorkspaceOrNull: mocks.findIntegration,
  },
}))
vi.mock("../src/external-agent-connector/service", () => ({
  externalAgentConnectorService: {
    getByInbox: vi.fn(),
    isCleanupOverdue: vi.fn(),
  },
}))
vi.mock("../src/webshop/service", () => ({ webshopService: {} }))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueExternalAgentConnectorCleanup: vi.fn(),
}))
vi.mock("../src/platform/settings", () => ({}))
vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.transaction },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  temporaryFileRepository: mocks.repo,
  workspaceRepository: { lockWorkspaceForChildWrite: mocks.lockWorkspace },
}))
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    getPresignedUpload: mocks.getPresignedUpload,
    headObject: mocks.headObject,
    deleteObject: mocks.deleteObject,
  },
}))

const { metaBusinessAgentService } = await import(
  "../src/meta-business-agent/service"
)
const { createMetaBusinessAgentKnowledgeIntake } = await import(
  "../src/meta-business-agent/knowledge-file-destination"
)
const { reconcileTemporaryFile } = await import("../src/temporary-file")

const SAFE_DESTINATION_NAME = /^[A-Za-z0-9_-]+-[0-9a-f]{12}\.pdf$/
const TRANSPORT_NAME = /^Price-List-[0-9a-f]{12}\.pdf$/
const gateway = createFakeGateway()
const intake = createMetaBusinessAgentKnowledgeIntake(gateway)
const request = { workspaceId: WORKSPACE_ID, inboxId: INBOX_ID, gateway }
const tx = { id: "tx" }
const enqueue = vi.fn()

const row = (overrides: Partial<TemporaryFileModel> = {}): TemporaryFileModel =>
  temporaryFileRow({
    workspaceId: WORKSPACE_ID,
    inboxId: INBOX_ID,
    status: "awaitingUpload",
    revision: 0,
    enqueueGeneration: 0,
    storagePath: `temporary-files/${WORKSPACE_ID}/metaBusinessAgentKnowledge/${INBOX_ID}/up-1`,
    sizeBytes: "1000",
    originalFileName: "Price List.pdf",
    destinationName: "Price-List-abcdef123456.pdf",
    ...overrides,
  })

beforeEach(() => {
  vi.resetAllMocks()
  resetRedisState(redis)
  for (const fn of Object.values(gateway)) {
    fn.mockReset()
  }
  mocks.findInbox.mockResolvedValue({ id: INBOX_ID, channel: "whatsapp" })
  mocks.findIntegration.mockResolvedValue({
    id: TARGET.integrationId,
    phoneNumberId: TARGET.entityId,
    wabaId: TARGET.accountId,
    businessId: "",
    auth: { tokens: { accessToken: TARGET.accessToken } },
  })
  mocks.transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(tx))
  mocks.lockWorkspace.mockResolvedValue(true)
  mocks.repo.countUnfinished.mockResolvedValue({ inbox: 0, workspace: 0 })
  mocks.repo.insertAwaiting.mockResolvedValue(row())
  mocks.getPresignedUpload.mockResolvedValue("https://s3.example/put?sig")
  mocks.deleteObject.mockResolvedValue(undefined)
  enqueue.mockResolvedValue(undefined)
})

describe("createFileUpload", () => {
  test("derives the storage path on the server and returns a five-minute presigned URL", async () => {
    const before = Date.now()

    const created = await metaBusinessAgentService.createFileUpload(request, {
      fileName: "Price List.PDF",
      sizeBytes: 1000,
    })

    const inserted = mocks.repo.insertAwaiting.mock.calls[0]?.[0]
    expect(inserted).toMatchObject({
      id: created.uploadId,
      workspaceId: WORKSPACE_ID,
      inboxId: INBOX_ID,
      purpose: "metaBusinessAgentKnowledge",
      createdByUserId: null,
      mimeType: "application/pdf",
      sizeBytes: "1000",
      destinationScopeKey: TARGET.entityId,
      originalFileName: "Price List.PDF",
      storagePath: `temporary-files/${WORKSPACE_ID}/metaBusinessAgentKnowledge/${INBOX_ID}/${created.uploadId}`,
    })
    expect(inserted.destinationName).toMatch(TRANSPORT_NAME)
    expect(mocks.getPresignedUpload).toHaveBeenCalledWith(inserted.storagePath)
    expect(created).toMatchObject({
      uploadUrl: "https://s3.example/put?sig",
      maxBytes: 100_000_000,
    })
    expect(created.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 299_000)
    expect(inserted.presignExpiresAt).toEqual(created.expiresAt)
    // The deadlines come from the destination's policy.
    expect(inserted.storageFinalizeAfter.getTime()).toBe(
      inserted.presignExpiresAt.getTime() + 10 * 60_000,
    )
    expect(inserted.nextActionAt.getTime()).toBeGreaterThanOrEqual(
      before + 65 * 60_000,
    )
  })

  test.each([
    ["a text file", "notes.txt"],
    ["no extension", "notes"],
    ["a hidden file", ".pdf"],
  ])("%s is an unsupported type", async (_name, fileName) => {
    await expect(
      metaBusinessAgentService.createFileUpload(request, {
        fileName,
        sizeBytes: 10,
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentFileTypeUnsupported" })

    expect(mocks.getPresignedUpload).not.toHaveBeenCalled()
  })

  test.each([
    ["../../x.pdf"],
    ["%2e%2e/x.pdf"],
    ["a\\b.pdf"],
    ["/x.pdf"],
  ])("a path-like name %j is refused before anything is signed or stored", async (fileName) => {
    await expect(
      metaBusinessAgentService.createFileUpload(request, {
        fileName,
        sizeBytes: 1000,
      }),
    ).rejects.toMatchObject({ field: "fileName" })

    expect(mocks.getPresignedUpload).not.toHaveBeenCalled()
    expect(mocks.repo.insertAwaiting).not.toHaveBeenCalled()
  })

  test.each([
    ["%2e%2e.pdf"],
    ["báo giá.pdf"],
    ["Price List.pdf"],
  ])("the name %j never reaches the storage key, which stays under the purpose's prefix", async (fileName) => {
    const created = await metaBusinessAgentService.createFileUpload(request, {
      fileName,
      sizeBytes: 1000,
    })

    const inserted = mocks.repo.insertAwaiting.mock.calls[0]?.[0]
    expect(inserted.storagePath).toBe(
      `temporary-files/${WORKSPACE_ID}/metaBusinessAgentKnowledge/${INBOX_ID}/${created.uploadId}`,
    )
    expect(mocks.getPresignedUpload).toHaveBeenCalledWith(inserted.storagePath)
    expect(inserted.destinationName).toMatch(SAFE_DESTINATION_NAME)
    expect(inserted.originalFileName).toBe(fileName)
  })

  test("an inbox that is not the workspace's is not found", async () => {
    mocks.findInbox.mockResolvedValue(null)

    await expect(
      metaBusinessAgentService.createFileUpload(request, {
        fileName: "a.pdf",
        sizeBytes: 10,
      }),
    ).rejects.toMatchObject({ code: "notFound" })
  })
})

describe("completeFileUpload", () => {
  test("a foreign or unknown upload is not found", async () => {
    mocks.repo.findById.mockResolvedValue(null)

    await expect(
      metaBusinessAgentService.completeFileUpload(request, "up-9", enqueue),
    ).rejects.toMatchObject({ code: "metaBusinessAgentUploadNotFound" })
    expect(mocks.repo.findById).toHaveBeenCalledWith({
      id: "up-9",
      workspaceId: WORKSPACE_ID,
      inboxId: INBOX_ID,
    })
  })
})

describe("getFileUpload and checkFileUpload", () => {
  test("getFileUpload reads the row and nothing else", async () => {
    mocks.repo.findById.mockResolvedValue(
      row({ status: "failed", errorCode: "fileChanged" }),
    )

    await expect(
      metaBusinessAgentService.getFileUpload(request, "up-1"),
    ).resolves.toEqual({
      uploadId: "up-1",
      status: "failed",
      fileId: null,
      errorCode: "fileChanged",
    })
    expect(gateway.listFiles).not.toHaveBeenCalled()
  })

  test("an expired upload reads as failed with the code expired, as before the status existed", async () => {
    mocks.repo.findById.mockResolvedValue(row({ status: "expired" }))

    await expect(
      metaBusinessAgentService.getFileUpload(request, "up-1"),
    ).resolves.toEqual({
      uploadId: "up-1",
      status: "failed",
      fileId: null,
      errorCode: "expired",
    })
  })

  test("a failing Meta list is an error the caller can retry, and the row is untouched", async () => {
    mocks.repo.findById.mockResolvedValue(row({ status: "outcomeUnknown" }))
    gateway.listFiles.mockRejectedValue(
      metaFailure("noAccess", { httpStatusCode: 403 }),
    )

    await expect(
      metaBusinessAgentService.checkFileUpload(request, "up-1"),
    ).rejects.toMatchObject({ code: "metaBusinessAgentNoAccess" })
    expect(mocks.repo.transition).not.toHaveBeenCalled()
  })
})

describe("overview cache after a row completes", () => {
  const OVERVIEW_TAG = `meta-business-agent:${INBOX_ID}`

  test("a reconcile that finds the file drops the inbox's cached overview", async () => {
    const unknown = row({ status: "processing" })
    gateway.listFiles.mockResolvedValue([
      { id: "f-1", file_name: unknown.destinationName },
    ])
    mocks.repo.transition.mockResolvedValue({ ...unknown, status: "succeeded" })

    await reconcileTemporaryFile(intake, TARGET, unknown as never)

    expect(redis.invalidateCacheByTags).toHaveBeenCalledWith([OVERVIEW_TAG])
  })
})

describe("listFiles", () => {
  test("joins Meta's files with our rows by destination name and shows in-flight rows", async () => {
    gateway.listFiles.mockResolvedValue([
      { id: "f-1", file_name: "Price-List-abcdef123456.pdf" },
      { id: "f-2", file_name: "from-whatsapp-manager.pdf" },
    ])
    mocks.repo.listByInbox.mockResolvedValue([
      row({
        id: "up-1",
        status: "succeeded",
        externalId: "f-1",
      }),
      row({
        id: "up-2",
        status: "processing",
        originalFileName: "New.pdf",
        destinationName: "New-111111111111.pdf",
      }),
      row({
        id: "up-3",
        status: "outcomeUnknown",
        originalFileName: "Lost.pdf",
        destinationName: "Lost-222222222222.pdf",
      }),
      row({
        id: "up-4",
        status: "failed",
        errorCode: "fileChanged",
        originalFileName: "Bad.pdf",
        destinationName: "Bad-333333333333.pdf",
      }),
    ])

    await expect(metaBusinessAgentService.listFiles(request)).resolves.toEqual([
      {
        id: "f-1",
        uploadId: "up-1",
        name: "Price List.pdf",
        source: "chatbotx",
        status: "added",
        errorCode: null,
      },
      {
        id: "f-2",
        uploadId: null,
        name: "from-whatsapp-manager.pdf",
        source: "other",
        status: "added",
        errorCode: null,
      },
      {
        id: null,
        uploadId: "up-2",
        name: "New.pdf",
        source: "chatbotx",
        status: "uploading",
        errorCode: null,
      },
      {
        id: null,
        uploadId: "up-3",
        name: "Lost.pdf",
        source: "chatbotx",
        status: "outcomeUnknown",
        errorCode: null,
      },
      {
        id: null,
        uploadId: "up-4",
        name: "Bad.pdf",
        source: "chatbotx",
        status: "failed",
        errorCode: "fileChanged",
      },
    ])
  })

  test("an unknown-outcome upload that Meta now lists once is settled to succeeded and listed as added", async () => {
    const unknown = row({ id: "up-1", status: "outcomeUnknown", revision: 3 })
    gateway.listFiles.mockResolvedValue([
      { id: "f-1", file_name: unknown.destinationName },
    ])
    mocks.repo.listByInbox.mockResolvedValue([unknown])
    mocks.repo.transition.mockResolvedValue(
      row({ id: "up-1", status: "succeeded", externalId: "f-1", revision: 4 }),
    )

    const rows = await metaBusinessAgentService.listFiles(request)

    expect(mocks.repo.transition).toHaveBeenCalledWith({
      from: { id: "up-1", status: "outcomeUnknown", revision: 3 },
      patch: expect.objectContaining({
        status: "succeeded",
        externalId: "f-1",
      }),
    })
    expect(rows).toEqual([
      expect.objectContaining({ id: "f-1", uploadId: "up-1", status: "added" }),
    ])
  })

  test("an unknown-outcome upload whose name Meta lists twice stays unknown", async () => {
    const unknown = row({ id: "up-1", status: "outcomeUnknown" })
    gateway.listFiles.mockResolvedValue([
      { id: "f-1", file_name: unknown.destinationName },
      { id: "f-2", file_name: unknown.destinationName },
    ])
    mocks.repo.listByInbox.mockResolvedValue([unknown])

    await metaBusinessAgentService.listFiles(request)

    expect(mocks.repo.transition).not.toHaveBeenCalled()
  })

  test("a completed row whose Meta file is gone is marked removed (once) and not listed", async () => {
    gateway.listFiles.mockResolvedValue([])
    mocks.repo.listByInbox.mockResolvedValue([
      row({
        id: "up-1",
        status: "succeeded",
        externalId: "f-1",
        finishedAt: new Date(Date.now() - 60_000),
      }),
      row({
        id: "up-2",
        status: "succeeded",
        externalId: "f-2",
        finishedAt: new Date(Date.now() - 60_000),
        deleteAfterAt: new Date(),
      }),
    ])

    await expect(metaBusinessAgentService.listFiles(request)).resolves.toEqual(
      [],
    )

    expect(mocks.repo.markRemoved).toHaveBeenCalledTimes(1)
    expect(mocks.repo.markRemoved).toHaveBeenCalledWith(
      expect.objectContaining({ id: "up-1", workspaceId: WORKSPACE_ID }),
    )
  })

  test("an upload that completed after the Meta list was requested is not marked removed: the list is merely older", async () => {
    gateway.listFiles.mockImplementation(async () => [])
    mocks.repo.listByInbox.mockResolvedValue([
      row({
        id: "up-1",
        status: "succeeded",
        externalId: "f-1",
        finishedAt: new Date(Date.now() + 5000),
      }),
      row({
        id: "up-2",
        status: "succeeded",
        externalId: "f-2",
        finishedAt: null,
      }),
    ])

    await expect(metaBusinessAgentService.listFiles(request)).resolves.toEqual(
      [],
    )

    expect(mocks.repo.markRemoved).not.toHaveBeenCalled()
  })
})

describe("dismissFileUpload", () => {
  test("marks a failed upload without a Meta file as removed, scoped by workspace and inbox, and never calls Meta", async () => {
    mocks.repo.findById.mockResolvedValue(row({ status: "expired" }))

    await metaBusinessAgentService.dismissFileUpload(request, "up-1")

    expect(mocks.repo.findById).toHaveBeenCalledWith({
      id: "up-1",
      workspaceId: WORKSPACE_ID,
      inboxId: INBOX_ID,
    })
    expect(mocks.repo.markRemoved).toHaveBeenCalledWith({
      id: "up-1",
      workspaceId: WORKSPACE_ID,
      deleteAfterAt: expect.any(Date),
      metadata: { version: 1, dismissedAt: expect.any(String) },
    })
    expect(gateway.deleteFile).not.toHaveBeenCalled()
  })

  test.each([
    ["an upload still in progress", { status: "processing" }],
    ["an upload that may have reached Meta", { status: "outcomeUnknown" }],
    ["a finished upload", { status: "succeeded", externalId: "f-1" }],
    [
      "a failed one that holds a Meta file",
      { status: "failed", externalId: "f-1" },
    ],
  ])("refuses %s", async (_label, overrides) => {
    mocks.repo.findById.mockResolvedValue(row(overrides))

    await expect(
      metaBusinessAgentService.dismissFileUpload(request, "up-1"),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
    expect(mocks.repo.markRemoved).not.toHaveBeenCalled()
  })

  test("a foreign or unknown upload is not found", async () => {
    mocks.repo.findById.mockResolvedValue(null)

    await expect(
      metaBusinessAgentService.dismissFileUpload(request, "up-9"),
    ).rejects.toMatchObject({ code: "metaBusinessAgentUploadNotFound" })
    expect(mocks.repo.markRemoved).not.toHaveBeenCalled()
  })

  test("a dismissed failed upload is no longer listed", async () => {
    gateway.listFiles.mockResolvedValue([])
    mocks.repo.listByInbox.mockResolvedValue([
      row({
        id: "up-1",
        status: "failed",
        metadata: { version: 1, dismissedAt: new Date().toISOString() },
      }),
      row({ id: "up-2", status: "failed", destinationName: "b.pdf" }),
    ])

    const rows = await metaBusinessAgentService.listFiles(request)

    expect(rows.map((file) => file.uploadId)).toEqual(["up-2"])
  })
})

describe("removeFile", () => {
  test("deletes the Meta file and marks our row, found by its external id and not by listing rows, under the knowledge lock", async () => {
    gateway.deleteFile.mockResolvedValue(undefined)
    mocks.repo.findByExternalId.mockResolvedValue(
      row({ id: "up-1", status: "succeeded", externalId: "f-1" }),
    )

    await metaBusinessAgentService.removeFile(request, "f-1")

    expect(mocks.repo.findByExternalId).toHaveBeenCalledWith({
      purpose: "metaBusinessAgentKnowledge",
      workspaceId: WORKSPACE_ID,
      inboxId: INBOX_ID,
      externalId: "f-1",
    })
    expect(mocks.repo.listByInbox).not.toHaveBeenCalled()
    expect(gateway.deleteFile).toHaveBeenCalledWith(TARGET, "f-1")
    expect(mocks.repo.markRemoved).toHaveBeenCalledWith(
      expect.objectContaining({ id: "up-1" }),
    )
    expect(redis.lockedKeys).toContain(
      `meta-business-agent:${INBOX_ID}:knowledge`,
    )
  })

  test("a 404 is done, and a file we never uploaded marks nothing", async () => {
    gateway.deleteFile.mockRejectedValue(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )
    mocks.repo.findByExternalId.mockResolvedValue(null)

    await expect(
      metaBusinessAgentService.removeFile(request, "f-9"),
    ).resolves.toBeUndefined()
    expect(mocks.repo.markRemoved).not.toHaveBeenCalled()
  })

  test("another failure leaves as its own error and marks nothing", async () => {
    gateway.deleteFile.mockRejectedValue(
      metaFailure("noAccess", { httpStatusCode: 403 }),
    )

    await expect(
      metaBusinessAgentService.removeFile(request, "f-1"),
    ).rejects.toMatchObject({
      code: "metaBusinessAgentNoAccess",
    })
    expect(mocks.repo.markRemoved).not.toHaveBeenCalled()
  })
})

describe("findFileUploadTarget", () => {
  test("is the number behind the inbox", async () => {
    expect(await intake.findTarget(request)).toEqual(TARGET)
  })

  test("is null once the integration is gone (a disconnected channel)", async () => {
    mocks.findIntegration.mockResolvedValue(null)

    expect(await intake.findTarget(request)).toBeNull()
  })

  test("is null once the inbox is gone", async () => {
    mocks.findInbox.mockResolvedValue(null)

    expect(await intake.findTarget(request)).toBeNull()
  })

  test("is null for a channel Meta's agent does not cover", async () => {
    mocks.findInbox.mockResolvedValue({ id: INBOX_ID, channel: "telegram" })

    expect(await intake.findTarget(request)).toBeNull()
  })

  test("another failure is not hidden as an unavailable target", async () => {
    mocks.findInbox.mockRejectedValue(new Error("database down"))

    await expect(intake.findTarget(request)).rejects.toThrow("database down")
  })
})
