import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

// The broadcast policy import reaches quota/workspace modules these narrow mocks omit.
vi.mock("../src/broadcast/plan-policy.service", () => ({
  broadcastPlanPolicyService: {},
}))

import { ChatbotXException } from "../src/errors"

const {
  mockAssertPublicUrl,
  mockDeleteObject,
  mockFindByWorkspaceIdGemini,
  mockFindByWorkspaceIdOpenAI,
  mockFindOrFail,
  mockGetPresignedDownload,
  mockInsert,
  mockInsertReturning,
  mockLoggerWarn,
  mockMarkChunked,
  mockQueueAdd,
  mockTxDeleteWhere,
  mockUploadFile,
  mockUploadFileFromUrl,
  mockFindManyAiFile,
  mockFindFirstAiFile,
  mockClaimProcessingRun,
  mockFinishProcessingRun,
  mockListChunks,
  mockFindChunksContaining,
  mockLoggerError,
  mockCreateId,
  mockHeadObject,
  mockGetEmbeddingAvailability,
  mockAssertCanStart,
} = vi.hoisted(() => {
  const mockInsertReturning = vi.fn()
  const mockInsertValues = vi.fn(() => ({ returning: mockInsertReturning }))
  const mockInsert = vi.fn(() => ({ values: mockInsertValues }))

  return {
    mockAssertPublicUrl: vi.fn(async () => undefined),
    mockDeleteObject: vi.fn(async () => undefined),
    mockFindByWorkspaceIdGemini: vi.fn(),
    mockFindByWorkspaceIdOpenAI: vi.fn(),
    mockFindOrFail: vi.fn(),
    mockGetPresignedDownload: vi.fn(
      async () => "https://cdn.example.com/signed",
    ),
    mockInsert,
    mockInsertReturning,
    mockLoggerWarn: vi.fn(),
    mockMarkChunked: vi.fn(),
    mockQueueAdd: vi.fn(),
    mockTxDeleteWhere: vi.fn(() => ({ returning: async () => [] })),
    mockUploadFile: vi.fn(),
    mockUploadFileFromUrl: vi.fn(),
    mockFindManyAiFile: vi.fn(async () => []),
    mockFindFirstAiFile: vi.fn(),
    mockClaimProcessingRun: vi.fn(),
    mockFinishProcessingRun: vi.fn(),
    mockListChunks: vi.fn(),
    mockFindChunksContaining: vi.fn(),
    mockLoggerError: vi.fn(),
    mockCreateId: vi.fn(() => "file-1"),
    mockHeadObject: vi.fn(),
    mockGetEmbeddingAvailability: vi.fn(),
    mockAssertCanStart: vi.fn(async () => undefined),
  }
})

vi.mock("@chatbotx.io/database/repositories", () => ({
  createAiFileEmbeddingRepository: () => ({
    claimProcessingRun: mockClaimProcessingRun,
    finishProcessingRun: mockFinishProcessingRun,
    listChunks: mockListChunks,
    findChunksContaining: mockFindChunksContaining,
    markChunked: mockMarkChunked,
  }),
}))

// Bump one chunker past its stored version so "outdated" is reachable today.
vi.mock("@chatbotx.io/database/partials", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/database/partials")>()
  return {
    ...actual,
    AI_FILE_CHUNKER_VERSIONS: {
      ...actual.AI_FILE_CHUNKER_VERSIONS,
      tabular: 2,
    },
  }
})

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      aiFileModel: {
        findFirst: mockFindFirstAiFile,
        findMany: mockFindManyAiFile,
      },
    },
    insert: mockInsert,
    transaction: vi.fn(async (callback: (tx: unknown) => unknown) =>
      callback({ delete: vi.fn(() => ({ where: mockTxDeleteWhere })) }),
    ),
    $count: vi.fn(async () => 0),
  },
  eq: vi.fn((field: unknown, value: unknown) => ({ field, value })),
  and: vi.fn((...args: unknown[]) => ({ and: args })),
  inArray: vi.fn((field: unknown, values: unknown) => ({ field, values })),
  findOrFail: mockFindOrFail,
  relationsFilterToSQL: vi.fn(),
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  aiFileModel: { id: "id", workspaceId: "workspaceId", createdAt: "createdAt" },
  aiEmbeddingModel: { id: "id", aiFileId: "aiFileId" },
}))

vi.mock("@chatbotx.io/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/utils")>()),
  createId: mockCreateId,
}))

class MockUploadValidationError extends Error {
  readonly reason?: string
  constructor(message: string, reason?: string) {
    super(message)
    this.name = "UploadValidationError"
    this.reason = reason
  }
}

vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    getPresignedDownload: mockGetPresignedDownload,
    deleteObject: mockDeleteObject,
    headObject: mockHeadObject,
  },
  uploadFile: mockUploadFile,
  uploadFileFromUrl: mockUploadFileFromUrl,
  UploadValidationError: MockUploadValidationError,
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  HeavyJobAction: { processAIFile: "processAIFile" },
  buildAIFileReindexJobId: (id: string, runId: string) =>
    `heavy-ai-file-${id}-reindex-${runId}`,
  getHeavyJobOptions: () => ({}),
  heavyQueue: { add: mockQueueAdd },
}))

vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({
    debug: vi.fn(),
    error: mockLoggerError,
    info: vi.fn(),
    warn: mockLoggerWarn,
  }),
}))

const { mockAssertDeletable, mockAssertEditable } = vi.hoisted(() => ({
  mockAssertDeletable: vi.fn(),
  mockAssertEditable: vi.fn(),
}))

// The template lock guard has its own suite; these tests cover the call sites.
vi.mock("../src/template/installed-resource.service", async () => ({
  ...(await import("./helpers/template-guard-mocks")).templateGuardMocks({
    useTransaction: true,
    assertDeletable: mockAssertDeletable,
    assertResourceEditable: mockAssertEditable,
  }),
}))

const lockedTx = { marker: "locked-tx" }
vi.mock("../src/template/template-resource-locks", () => ({
  withTemplateLockedTransaction: (run: (tx: unknown) => unknown) =>
    run(lockedTx),
}))

const dispatchAuditRecord = vi.fn()
vi.mock("../src/audit/dispatcher", () => ({ dispatchAuditRecord }))

vi.mock("../src/net/ssrf-guard", () => ({
  assertPublicUrl: mockAssertPublicUrl,
}))

vi.mock("../src/integration-openai/service", () => ({
  integrationOpenAIService: { findByWorkspaceId: mockFindByWorkspaceIdOpenAI },
}))

vi.mock("../src/integration-gemini/service", () => ({
  integrationGeminiService: { findByWorkspaceId: mockFindByWorkspaceIdGemini },
}))

// The embedding decision has its own tests (ai-platform-embedding-availability);
// here it follows the integration mocks, as the gate did before AI Platform.
vi.mock("../src/ai-platform/workspace-service", () => ({
  aiPlatformWorkspaceService: {
    getEmbeddingAvailability: mockGetEmbeddingAvailability,
  },
}))

vi.mock("../src/ai-platform/credit-service", () => ({
  aiPlatformCreditService: { assertCanStart: mockAssertCanStart },
}))

const ownAvailability = (provider: "openai" | "gemini") => {
  const model =
    provider === "openai" ? "text-embedding-ada-002" : "gemini-embedding-001"
  return { kind: "own", provider, model, modelKey: `${provider}:${model}` }
}

const { aiFileService, AI_FILE_MAX_UPLOAD_BYTES } = await import(
  "../src/ai-file/service"
)
const { AiPlatformError } = await import("../src/ai-platform/types")

const workspaceId = "workspace-1"

function lastAuditDetail(): string {
  return dispatchAuditRecord.mock.calls.at(-1)?.[0]?.detail
}

beforeEach(() => {
  vi.clearAllMocks()
  mockFindByWorkspaceIdOpenAI.mockResolvedValue({ id: "openai-1" })
  mockFindByWorkspaceIdGemini.mockResolvedValue(undefined)
  mockGetEmbeddingAvailability.mockImplementation(async (id: string) => {
    if (await mockFindByWorkspaceIdOpenAI(id)) {
      return ownAvailability("openai")
    }
    if (await mockFindByWorkspaceIdGemini(id)) {
      return ownAvailability("gemini")
    }
    return { kind: "none" }
  })
  mockAssertCanStart.mockResolvedValue(undefined)
  mockInsertReturning.mockResolvedValue([
    {
      id: "file-1",
      path: "workspaces/workspace-1/ai-files/uploaded.pdf",
      name: "manual.pdf",
      mimeType: "application/pdf",
      size: 456,
      workspaceId,
    },
  ])
  mockGetPresignedDownload.mockResolvedValue("https://cdn.example.com/signed")
  mockFindOrFail.mockResolvedValue({
    id: "file-1",
    path: "workspaces/workspace-1/ai-files/file-1",
    workspaceId,
  })
  mockFindFirstAiFile.mockResolvedValue({
    id: "file-1",
    path: "workspaces/workspace-1/ai-files/uploaded.pdf",
    name: "manual.pdf",
    mimeType: "application/pdf",
    size: 456,
    workspaceId,
    aiEmbeddings: [],
  })
  mockClaimProcessingRun.mockResolvedValue(true)
  mockFinishProcessingRun.mockResolvedValue(true)
  mockCreateId.mockImplementation(() => "file-1")
  mockHeadObject.mockResolvedValue({
    ContentLength: 456,
    ContentType: "application/pdf",
  })
})

describe("aiFileService.create", () => {
  test("path mode inserts, enqueues the heavy job, and audits (matches today's private behavior)", async () => {
    const result = await aiFileService.create(workspaceId, {
      name: "manual.pdf",
      path: "workspaces/workspace-1/ai-files/uploaded.pdf",
      mimeType: "application/pdf",
      size: 456,
    })

    expect(mockInsertReturning).toHaveBeenCalled()
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "processAIFile",
      {
        type: "processAIFile",
        data: expect.objectContaining({
          aiFileId: "file-1",
          runId: expect.any(String),
        }),
      },
      { jobId: "heavy-ai-file-file-1" },
    )
    expect(lastAuditDetail()).toBe("created a new Knowledge (#file-1)")
    expect(result.processingStatus).toBe("pending")
    expect(result.chunksCount).toBe(0)
    expect(result.processingRun).toEqual(
      expect.objectContaining({ status: "queued", heartbeatAt: null }),
    )
  })

  test.each([
    ["another workspace's object", "workspaces/workspace-2/ai-files/x.pdf"],
    [
      "a different folder of this workspace",
      "workspaces/workspace-1/secrets/x",
    ],
    [
      "a path that climbs out of the prefix",
      "workspaces/workspace-1/ai-files/../../workspace-2/ai-files/x",
    ],
    ["a bare key", "uploads/x.pdf"],
  ])("path mode refuses %s", async (_label, path) => {
    await expect(
      aiFileService.create(workspaceId, {
        name: "x.pdf",
        path,
        mimeType: "application/pdf",
        size: 1,
      }),
    ).rejects.toMatchObject({ httpStatusCode: 400 })

    expect(mockInsertReturning).not.toHaveBeenCalled()
  })

  test("file mode uploads the file and returns a pending resource", async () => {
    const file = new File(["hello"], "manual.pdf", {
      type: "application/pdf",
    })
    mockUploadFile.mockResolvedValue({
      name: "manual.pdf",
      mimeType: "application/pdf",
      originPath: "workspaces/workspace-1/ai-files/file-1",
      size: 5,
      fileType: "file",
    })

    const result = await aiFileService.create(workspaceId, { file })

    expect(mockUploadFile).toHaveBeenCalledWith(
      file,
      "workspaces/workspace-1/ai-files/file-1",
      "private",
    )
    expect(result.processingStatus).toBe("pending")
    expect(result.chunksCount).toBe(0)
  })

  test("url mode checks SSRF safety before downloading", async () => {
    mockUploadFileFromUrl.mockResolvedValue({
      name: "manual.pdf",
      mimeType: "application/pdf",
      originPath: "workspaces/workspace-1/ai-files/file-1",
      size: 5,
      fileType: "file",
    })

    await aiFileService.create(workspaceId, {
      url: "https://example.com/manual.pdf",
    })

    expect(mockUploadFileFromUrl).toHaveBeenCalledWith(
      "https://example.com/manual.pdf",
      "workspaces/workspace-1/ai-files/file-1",
      "private",
      AI_FILE_MAX_UPLOAD_BYTES,
      expect.any(Function),
      expect.any(AbortSignal),
      expect.any(Function),
    )

    // The guard runs inside uploadFileFromUrl (once per redirect hop), so
    // assert the callback delegates rather than that the service called it
    // directly.
    const validate = mockUploadFileFromUrl.mock.calls[0][4]
    await validate("https://example.com/redirected.pdf")
    expect(mockAssertPublicUrl).toHaveBeenCalledWith(
      "https://example.com/redirected.pdf",
      "AI file URL",
    )
  })

  test("url mode surfaces an SSRF rejection as a businessError without fetching", async () => {
    mockAssertPublicUrl.mockRejectedValueOnce(new Error("blocked host"))
    mockUploadFileFromUrl.mockImplementation(
      async (
        url: string,
        _path: string,
        _visibility: string,
        _maxBytes: number,
        validate: (candidateUrl: string) => Promise<void>,
      ) => {
        await validate(url)
        throw new Error("unreachable: validate should have thrown")
      },
    )

    const error = await aiFileService
      .create(workspaceId, { url: "http://169.254.169.254/latest" })
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ChatbotXException)
    expect((error as ChatbotXException).code).toBe("businessError")
    // The guard's own message (which echoes the submitted URL) must never
    // reach the caller — it is replaced with a safe, generic message.
    expect((error as ChatbotXException).message).toBe(
      "The provided URL is not allowed",
    )
    expect((error as ChatbotXException).message).not.toContain(
      "169.254.169.254",
    )
  })

  test("url mode reports an infrastructure failure as a generic 5xx without leaking details", async () => {
    mockUploadFileFromUrl.mockRejectedValueOnce(
      new Error("connect ECONNREFUSED 10.0.4.12:9000"),
    )

    const error = await aiFileService
      .create(workspaceId, { url: "https://example.com/manual.pdf" })
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ChatbotXException)
    expect((error as ChatbotXException).code).toBe("systemError")
    expect((error as ChatbotXException).httpStatusCode).toBe(502)
    expect((error as ChatbotXException).message).not.toContain("ECONNREFUSED")
    expect((error as ChatbotXException).message).not.toContain("10.0.4.12")
  })

  test("passes on AI Platform when the owner has credits, and reports it", async () => {
    mockGetEmbeddingAvailability.mockResolvedValue({
      kind: "aiPlatform",
      provider: "gemini",
      model: "gemini-embedding-001",
      modelKey: "gemini:gemini-embedding-001",
      free: false,
      ownerId: "owner-1",
    })

    const file = await aiFileService.create(workspaceId, {
      name: "manual.pdf",
      path: "workspaces/workspace-1/ai-files/uploaded.pdf",
      mimeType: "application/pdf",
      size: 456,
    })

    expect(mockAssertCanStart).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: "owner-1", free: false }),
    )
    expect(file.embeddingTarget).toEqual({
      provider: "gemini",
      model: "gemini-embedding-001",
      aiPlatform: true,
    })
    expect(mockInsert).toHaveBeenCalled()
  })

  test("refuses with 402 aiPlatformCreditsExhausted when AI Platform has no credits left", async () => {
    mockGetEmbeddingAvailability.mockResolvedValue({
      kind: "aiPlatform",
      provider: "openai",
      model: "text-embedding-ada-002",
      modelKey: "openai:text-embedding-ada-002",
      free: false,
      ownerId: "owner-1",
    })
    mockAssertCanStart.mockRejectedValueOnce(
      new AiPlatformError("creditsExhausted"),
    )

    const error = await aiFileService
      .create(workspaceId, {
        name: "manual.pdf",
        path: "workspaces/workspace-1/ai-files/uploaded.pdf",
        mimeType: "application/pdf",
        size: 456,
      })
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ChatbotXException)
    expect((error as ChatbotXException).code).toBe("aiPlatformCreditsExhausted")
    expect((error as ChatbotXException).httpStatusCode).toBe(402)
    expect(mockInsert).not.toHaveBeenCalled()
  })

  test("a workspace's own key is never checked for AI credits", async () => {
    await aiFileService.create(workspaceId, {
      name: "manual.pdf",
      path: "workspaces/workspace-1/ai-files/uploaded.pdf",
      mimeType: "application/pdf",
      size: 456,
    })

    expect(mockAssertCanStart).not.toHaveBeenCalled()
  })

  test("rejects when neither OpenAI nor Gemini is configured", async () => {
    mockFindByWorkspaceIdOpenAI.mockResolvedValue(undefined)
    mockFindByWorkspaceIdGemini.mockResolvedValue(undefined)

    const error = await aiFileService
      .create(workspaceId, {
        name: "manual.pdf",
        path: "workspaces/workspace-1/ai-files/uploaded.pdf",
        mimeType: "application/pdf",
        size: 456,
      })
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ChatbotXException)
    expect((error as ChatbotXException).code).toBe("noEmbeddingProvider")
    expect((error as ChatbotXException).message).toContain(
      "No embedding provider configured",
    )
    expect(mockInsert).not.toHaveBeenCalled()
  })
})

describe("aiFileService.create source checks", () => {
  type Validator = (response: {
    finalUrl: string
    mimeType: string
    contentDisposition: string | null
    contentLength: number | null
  }) =>
    | Promise<{ mimeType?: string; name?: string }>
    | { mimeType?: string; name?: string }

  /** Runs the service's response validator the way uploadFileFromUrl does. */
  function stubDownload(response: {
    finalUrl: string
    mimeType: string
    contentDisposition?: string | null
  }) {
    mockUploadFileFromUrl.mockImplementation(
      async (
        _url: string,
        _path: string,
        _acl: string,
        _maxBytes: number,
        _validateUrl: unknown,
        _signal: AbortSignal,
        validateResponse: Validator,
      ) => {
        const overrides = await validateResponse({
          contentDisposition: null,
          contentLength: null,
          ...response,
        })
        return {
          name: overrides.name ?? "export",
          mimeType: overrides.mimeType ?? response.mimeType,
          originPath: "workspaces/workspace-1/ai-files/file-1",
          size: 10,
          fileType: "file",
        }
      },
    )
  }

  const insertedValues = () =>
    (mockInsert.mock.results[0]?.value as { values: ReturnType<typeof vi.fn> })
      .values.mock.calls[0]?.[0]

  const rejection = async (promise: Promise<unknown>) =>
    (await promise.catch((caught: unknown) => caught)) as ChatbotXException & {
      reason?: string
      maxBytes?: number
    }

  test("downloads a Google Doc through its plain-text export", async () => {
    stubDownload({
      finalUrl: "https://doc-0s-docs.googleusercontent.com/export/abc",
      mimeType: "text/plain; charset=utf-8",
      contentDisposition: 'attachment; filename="Handbook.txt"',
    })

    await aiFileService.create(workspaceId, {
      url: "https://docs.google.com/document/d/abc/edit",
    })

    expect(mockUploadFileFromUrl.mock.calls[0]?.[0]).toBe(
      "https://docs.google.com/document/d/abc/export?format=txt",
    )
    expect(insertedValues()).toEqual(
      expect.objectContaining({ name: "Handbook.txt", mimeType: "text/plain" }),
    )
  })

  test("refuses a Google file that redirects to a sign-in page", async () => {
    stubDownload({
      finalUrl: "https://accounts.google.com/ServiceLogin?continue=x",
      mimeType: "text/html",
    })

    const error = await rejection(
      aiFileService.create(workspaceId, {
        url: "https://docs.google.com/spreadsheets/d/abc/edit",
      }),
    )

    expect(error.code).toBe("businessError")
    expect(error.httpStatusCode).toBe(400)
    expect(error.reason).toBe("googleFileNotPublic")
    expect(mockInsert).not.toHaveBeenCalled()
  })

  test("refuses a Google export with an unexpected type", async () => {
    stubDownload({
      finalUrl: "https://docs.google.com/document/d/abc/export?format=txt",
      mimeType: "text/html; charset=utf-8",
    })

    const error = await rejection(
      aiFileService.create(workspaceId, {
        url: "https://docs.google.com/document/d/abc/edit",
      }),
    )

    expect(error.reason).toBe("googleFileNotPublic")
  })

  test("refuses a publish-to-web link without downloading", async () => {
    const error = await rejection(
      aiFileService.create(workspaceId, {
        url: "https://docs.google.com/document/d/e/2PACX-x/pub",
      }),
    )

    expect(error.reason).toBe("googlePublishedNotSupported")
    expect(mockUploadFileFromUrl).not.toHaveBeenCalled()
  })

  test("infers an octet-stream download's type from Content-Disposition", async () => {
    stubDownload({
      finalUrl: "https://cdn.example.com/download?id=1",
      mimeType: "application/octet-stream",
      contentDisposition: 'attachment; filename="manual.pdf"',
    })

    await aiFileService.create(workspaceId, {
      url: "https://cdn.example.com/download?id=1",
    })

    expect(insertedValues()).toEqual(
      expect.objectContaining({
        name: "manual.pdf",
        mimeType: "application/pdf",
      }),
    )
  })

  test("refuses an octet-stream download whose type cannot be inferred", async () => {
    stubDownload({
      finalUrl: "https://cdn.example.com/blob",
      mimeType: "application/octet-stream",
    })

    const error = await rejection(
      aiFileService.create(workspaceId, {
        url: "https://cdn.example.com/blob",
      }),
    )

    expect(error.reason).toBe("unsupportedFileType")
    expect(mockInsert).not.toHaveBeenCalled()
  })

  test("refuses a direct download of a non-knowledge type", async () => {
    stubDownload({
      finalUrl: "https://cdn.example.com/a.png",
      mimeType: "image/png",
    })

    const error = await rejection(
      aiFileService.create(workspaceId, {
        url: "https://cdn.example.com/a.png",
      }),
    )

    expect(error.reason).toBe("unsupportedFileType")
  })

  test("reports an aborted download as downloadTimedOut", async () => {
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(AbortSignal.abort())
    mockUploadFileFromUrl.mockRejectedValueOnce(
      new DOMException("The operation was aborted", "TimeoutError"),
    )

    const error = await rejection(
      aiFileService.create(workspaceId, { url: "https://slow.example.com/a" }),
    )
    timeoutSpy.mockRestore()

    expect(error.message).toBe("Download timed out")
    expect(error.reason).toBe("downloadTimedOut")
  })

  test("keeps a filesystem reason and adds maxBytes for fileTooLarge", async () => {
    mockUploadFileFromUrl.mockRejectedValueOnce(
      new MockUploadValidationError("File exceeds", "fileTooLarge"),
    )

    const error = await rejection(
      aiFileService.create(workspaceId, { url: "https://example.com/a.pdf" }),
    )

    expect(error.code).toBe("businessError")
    expect(error.reason).toBe("fileTooLarge")
    expect(error.maxBytes).toBe(AI_FILE_MAX_UPLOAD_BYTES)
    // The public API must not fold anything into the message.
    expect(error.data).toBeUndefined()
  })

  test("logs a storage failure with the hostname only", async () => {
    mockUploadFileFromUrl.mockRejectedValueOnce(new Error("s3 down"))

    await rejection(
      aiFileService.create(workspaceId, {
        url: "https://files.example.com/a.pdf?token=secret-token",
      }),
    )

    const [fields] = mockLoggerError.mock.calls[0] ?? []
    expect(fields).toEqual(
      expect.objectContaining({
        workspaceId,
        sourceKind: "url",
        hostname: "files.example.com",
      }),
    )
    expect(JSON.stringify(fields)).not.toContain("secret-token")
  })

  test("file mode infers a missing type from the name", async () => {
    mockUploadFile.mockResolvedValue({
      name: "notes.md",
      mimeType: "application/octet-stream",
      originPath: "workspaces/workspace-1/ai-files/file-1",
      size: 5,
      fileType: "file",
    })

    await aiFileService.create(workspaceId, {
      file: new File(["# hi"], "notes.md"),
    })

    expect(insertedValues()).toEqual(
      expect.objectContaining({ mimeType: "text/markdown" }),
    )
  })

  test("file mode refuses an unknown type before uploading", async () => {
    const error = await rejection(
      aiFileService.create(workspaceId, { file: new File(["x"], "blob") }),
    )

    expect(error.reason).toBe("unsupportedFileType")
    expect(mockUploadFile).not.toHaveBeenCalled()
  })

  const pathInput = {
    name: "manual.pdf",
    path: "workspaces/workspace-1/ai-files/uploaded.pdf",
    mimeType: "application/pdf",
    size: 1,
  }

  test("path mode records the stored size and type", async () => {
    mockHeadObject.mockResolvedValueOnce({
      ContentLength: 999,
      ContentType: "binary/octet-stream",
    })

    await aiFileService.create(workspaceId, pathInput)

    expect(insertedValues()).toEqual(
      expect.objectContaining({ size: 999, mimeType: "application/pdf" }),
    )
  })

  test("path mode deletes and refuses an object over the limit", async () => {
    mockHeadObject.mockResolvedValueOnce({
      ContentLength: AI_FILE_MAX_UPLOAD_BYTES + 1,
      ContentType: "application/pdf",
    })

    const error = await rejection(aiFileService.create(workspaceId, pathInput))

    expect(error.reason).toBe("fileTooLarge")
    expect(mockDeleteObject).toHaveBeenCalledWith(pathInput.path)
    expect(mockInsert).not.toHaveBeenCalled()
  })

  test("path mode deletes and refuses a non-knowledge type", async () => {
    mockHeadObject.mockResolvedValueOnce({
      ContentLength: 10,
      ContentType: "image/png",
    })

    const error = await rejection(aiFileService.create(workspaceId, pathInput))

    expect(error.reason).toBe("unsupportedFileType")
    expect(mockDeleteObject).toHaveBeenCalledWith(pathInput.path)
  })

  test("path mode keeps the original refusal when the delete fails", async () => {
    mockHeadObject.mockResolvedValueOnce({
      ContentLength: 10,
      ContentType: "image/png",
    })
    mockDeleteObject.mockRejectedValueOnce(new Error("s3 down"))

    const error = await rejection(aiFileService.create(workspaceId, pathInput))

    expect(error.reason).toBe("unsupportedFileType")
    expect(mockLoggerWarn).toHaveBeenCalled()
  })

  test("path mode refuses a foreign prefix without deleting it", async () => {
    const error = await rejection(
      aiFileService.create(workspaceId, {
        ...pathInput,
        path: "workspaces/workspace-2/ai-files/x.pdf",
      }),
    )

    expect(error.reason).toBe("uploadPathNotAllowed")
    expect(mockHeadObject).not.toHaveBeenCalled()
    expect(mockDeleteObject).not.toHaveBeenCalled()
  })
})

describe("aiFileService.create when enqueueing fails", () => {
  const pathInput = {
    name: "manual.pdf",
    path: "workspaces/workspace-1/ai-files/uploaded.pdf",
    mimeType: "application/pdf",
    size: 456,
  }

  test("records enqueueFailed, audits, and still returns the stored file", async () => {
    const enqueueError = new Error("redis unavailable")
    mockQueueAdd.mockRejectedValueOnce(enqueueError)

    const result = await aiFileService.create(workspaceId, pathInput)

    expect(mockFinishProcessingRun).toHaveBeenCalledWith(
      expect.objectContaining({
        aiFileId: "file-1",
        workspaceId,
        runId: "file-1",
        status: "error",
        error: "enqueueFailed",
      }),
    )
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.anything(), runId: "file-1" }),
      "Failed to enqueue AI file processing",
    )
    expect(mockLoggerError.mock.calls[0]?.[0]).not.toHaveProperty("error")
    expect(lastAuditDetail()).toBe("created a new Knowledge (#file-1)")
    expect(mockTxDeleteWhere).not.toHaveBeenCalled()
    expect(result.processingRun).toEqual(
      expect.objectContaining({
        status: "error",
        error: "enqueueFailed",
        finishedAt: expect.any(String),
      }),
    )
  })

  test("keeps the queued run when recording the failure also fails", async () => {
    mockQueueAdd.mockRejectedValueOnce(new Error("redis unavailable"))
    mockFinishProcessingRun.mockRejectedValueOnce(new Error("db unavailable"))

    const result = await aiFileService.create(workspaceId, pathInput)

    expect(result.processingRun).toEqual(
      expect.objectContaining({ status: "queued", error: null }),
    )
    expect(mockLoggerError).toHaveBeenCalledTimes(2)
  })
})

describe("aiFileService.reindex", () => {
  test("claims a run and enqueues it with a unique reindex job id", async () => {
    const result = await aiFileService.reindex({ workspaceId, id: "file-1" })

    expect(mockClaimProcessingRun).toHaveBeenCalledWith(
      expect.objectContaining({
        aiFileId: "file-1",
        workspaceId,
        run: expect.objectContaining({ status: "queued", heartbeatAt: null }),
      }),
    )
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "processAIFile",
      expect.objectContaining({
        data: expect.objectContaining({ aiFileId: "file-1", runId: "file-1" }),
      }),
      { jobId: "heavy-ai-file-file-1-reindex-file-1" },
    )
    expect(result.coalesced).toBe(false)
  })

  test("coalesces without adding another job when an active run owns the file", async () => {
    mockClaimProcessingRun.mockResolvedValueOnce(false)

    const result = await aiFileService.reindex({ workspaceId, id: "file-1" })

    expect(result.coalesced).toBe(true)
    expect(mockQueueAdd).not.toHaveBeenCalled()
  })

  test("marks the run as enqueueFailed before surfacing an enqueue failure", async () => {
    mockQueueAdd.mockRejectedValueOnce(new Error("redis unavailable"))

    const error = await aiFileService
      .reindex({ workspaceId, id: "file-1" })
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ChatbotXException)
    expect((error as ChatbotXException).httpStatusCode).toBe(502)
    expect(mockFinishProcessingRun).toHaveBeenCalledWith(
      expect.objectContaining({ status: "error", error: "enqueueFailed" }),
    )
  })
  test("gives every claimed run its own job id", async () => {
    mockCreateId.mockImplementationOnce(() => "run-a")
    await aiFileService.reindex({ workspaceId, id: "file-1" })
    mockCreateId.mockImplementationOnce(() => "run-b")
    await aiFileService.reindex({ workspaceId, id: "file-1" })

    expect(mockQueueAdd.mock.calls.map((call) => call[2].jobId)).toEqual([
      "heavy-ai-file-file-1-reindex-run-a",
      "heavy-ai-file-file-1-reindex-run-b",
    ])
  })

  test("does not audit a coalesced reindex", async () => {
    mockClaimProcessingRun.mockResolvedValueOnce(false)

    await aiFileService.reindex({ workspaceId, id: "file-1" })

    expect(dispatchAuditRecord).not.toHaveBeenCalled()
  })

  test("audits a claimed reindex", async () => {
    await aiFileService.reindex({ workspaceId, id: "file-1" })

    expect(lastAuditDetail()).toBe("reindexed a Knowledge (#file-1)")
  })

  test("rejects a file of another workspace without claiming", async () => {
    mockFindFirstAiFile.mockResolvedValueOnce(undefined)

    await expect(
      aiFileService.reindex({ workspaceId: "workspace-2", id: "file-1" }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(mockClaimProcessingRun).not.toHaveBeenCalled()
  })

  test("rejects a workspace without an embedding provider before claiming", async () => {
    mockFindByWorkspaceIdOpenAI.mockResolvedValue(undefined)
    mockFindByWorkspaceIdGemini.mockResolvedValue(undefined)

    await expect(
      aiFileService.reindex({ workspaceId, id: "file-1" }),
    ).rejects.toMatchObject({ code: "noEmbeddingProvider" })
    expect(mockClaimProcessingRun).not.toHaveBeenCalled()
  })
})

describe("aiFileService.reindex with chunking parameters", () => {
  test("stores the normalized parameters in the claim", async () => {
    await aiFileService.reindex({
      workspaceId,
      id: "file-1",
      chunkingConfig: { chunkSize: 300, overlapSize: 400 },
    })

    expect(mockClaimProcessingRun).toHaveBeenCalledWith(
      expect.objectContaining({
        chunkingConfig: {
          strategy: "auto",
          chunkSize: 300,
          overlapSize: 150,
          tabularHeaderRow: 1,
        },
      }),
    )
  })

  test("null resets to the defaults and omitting keeps the stored ones", async () => {
    await aiFileService.reindex({
      workspaceId,
      id: "file-1",
      chunkingConfig: null,
    })
    expect(mockClaimProcessingRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ chunkingConfig: null }),
    )

    await aiFileService.reindex({ workspaceId, id: "file-1" })
    expect(
      mockClaimProcessingRun.mock.calls.at(-1)?.[0].chunkingConfig,
    ).toBeUndefined()
  })

  test("guards re-chunking first inside the locked transaction, then claims on it", async () => {
    await aiFileService.reindex({
      workspaceId,
      id: "file-1",
      chunkingConfig: { chunkSize: 500 },
    })

    expect(mockAssertEditable).toHaveBeenCalledWith(
      expect.objectContaining({
        resourceKind: "aiFile",
        resourceIds: ["file-1"],
        changedKeys: ["chunkingConfig"],
        tx: lockedTx,
      }),
    )
    expect(mockAssertEditable.mock.invocationCallOrder[0]).toBeLessThan(
      mockClaimProcessingRun.mock.invocationCallOrder[0] as number,
    )
  })

  test("a blocked re-chunk neither claims nor enqueues", async () => {
    mockAssertEditable.mockRejectedValueOnce(new Error("locked"))

    await expect(
      aiFileService.reindex({
        workspaceId,
        id: "file-1",
        chunkingConfig: null,
      }),
    ).rejects.toThrow("locked")
    expect(mockClaimProcessingRun).not.toHaveBeenCalled()
    expect(mockQueueAdd).not.toHaveBeenCalled()
  })

  test("a plain reindex never takes the guard or a lock", async () => {
    mockAssertEditable.mockClear()

    await aiFileService.reindex({ workspaceId, id: "file-1" })

    expect(mockAssertEditable).not.toHaveBeenCalled()
    expect(mockClaimProcessingRun).toHaveBeenCalled()
  })

  test("rejects parameters outside the limits without claiming", async () => {
    await expect(
      aiFileService.reindex({
        workspaceId,
        id: "file-1",
        chunkingConfig: { chunkSize: 50 },
      }),
    ).rejects.toMatchObject({ code: "validation", field: "chunkingConfig" })
    expect(mockClaimProcessingRun).not.toHaveBeenCalled()
    expect(mockQueueAdd).not.toHaveBeenCalled()
  })

  test("answers 409 instead of coalescing when parameters were sent", async () => {
    mockClaimProcessingRun.mockResolvedValueOnce(false)

    await expect(
      aiFileService.reindex({
        workspaceId,
        id: "file-1",
        chunkingConfig: { chunkSize: 500 },
      }),
    ).rejects.toMatchObject({ code: "conflict", httpStatusCode: 409 })
    expect(mockQueueAdd).not.toHaveBeenCalled()
  })

  test("a null reset on an active run is also a conflict", async () => {
    mockClaimProcessingRun.mockResolvedValueOnce(false)

    await expect(
      aiFileService.reindex({
        workspaceId,
        id: "file-1",
        chunkingConfig: null,
      }),
    ).rejects.toMatchObject({ code: "conflict" })
  })
})

describe("aiFileService.listChunks", () => {
  test("rejects a file of another workspace", async () => {
    mockFindFirstAiFile.mockResolvedValueOnce(undefined)

    await expect(
      aiFileService.listChunks({
        workspaceId: "workspace-2",
        aiFileId: "file-1",
        limit: 2,
      }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(mockListChunks).not.toHaveBeenCalled()
  })

  test.each([
    ["not base64 json", "abc"],
    ["a legacy plain id", "2"],
    [
      "a cursor with a non-numeric id",
      Buffer.from(JSON.stringify({ i: 1, id: "x" })).toString("base64url"),
    ],
    [
      "a cursor with a negative position",
      Buffer.from(JSON.stringify({ i: -1, id: "2" })).toString("base64url"),
    ],
  ])("rejects %s as a cursor before querying", async (_label, cursor) => {
    await expect(
      aiFileService.listChunks({
        workspaceId,
        aiFileId: "file-1",
        limit: 2,
        cursor,
      }),
    ).rejects.toMatchObject({ code: "invalidCursor", httpStatusCode: 400 })
    expect(mockListChunks).not.toHaveBeenCalled()
  })

  const row = (id: string, chunkIndex: number | null) => ({
    id,
    content: id,
    status: "success",
    createdAt: new Date("2026-10-24T00:00:00.000Z"),
    chunkIndex,
  })
  const decode = (cursor: string | null) =>
    JSON.parse(Buffer.from(cursor ?? "", "base64url").toString("utf8"))

  test("returns an opaque nextCursor only when another page exists", async () => {
    mockListChunks.mockResolvedValueOnce([
      row("11", 0),
      row("12", 1),
      row("13", 2),
    ])
    const firstPage = await aiFileService.listChunks({
      workspaceId,
      aiFileId: "file-1",
      limit: 2,
    })
    expect(firstPage.data.map((chunk) => chunk.id)).toEqual(["11", "12"])
    expect(decode(firstPage.nextCursor)).toEqual({ i: 1, id: "12" })

    mockListChunks.mockResolvedValueOnce([row("13", 2)])
    const lastPage = await aiFileService.listChunks({
      workspaceId,
      aiFileId: "file-1",
      limit: 2,
      cursor: firstPage.nextCursor ?? undefined,
    })
    expect(lastPage.nextCursor).toBeNull()
    expect(mockListChunks).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: { chunkIndex: 1, id: "12" } }),
    )
  })

  test("encodes a null position for unnumbered rows", async () => {
    mockListChunks.mockResolvedValueOnce([
      row("21", null),
      row("22", null),
      row("23", null),
    ])

    const page = await aiFileService.listChunks({
      workspaceId,
      aiFileId: "file-1",
      limit: 2,
    })

    expect(decode(page.nextCursor)).toEqual({ i: null, id: "22" })
    expect(page.data[0]?.chunkIndex).toBeNull()
  })

  test("passes fromChunkIndex to the first page", async () => {
    mockListChunks.mockResolvedValueOnce([])

    await aiFileService.listChunks({
      workspaceId,
      aiFileId: "file-1",
      limit: 2,
      fromChunkIndex: 7,
    })

    expect(mockListChunks).toHaveBeenCalledWith(
      expect.objectContaining({ fromChunkIndex: 7, cursor: undefined }),
    )
  })
})

describe("aiFileService.findChunksContaining", () => {
  test("escapes LIKE wildcards and scopes to files of the workspace", async () => {
    mockFindManyAiFile.mockResolvedValueOnce([
      { id: "1", name: "a.xlsx" },
    ] as never)
    mockFindChunksContaining.mockResolvedValueOnce([
      { id: "c1", aiFileId: "1", chunkIndex: 3 },
    ])

    const matches = await aiFileService.findChunksContaining({
      workspaceId,
      fileIds: ["1", "9"],
      text: "50%_off\\",
    })

    expect(mockFindChunksContaining).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId,
        fileIds: ["1"],
        pattern: "%50\\%\\_off\\\\%",
      }),
    )
    expect(matches).toEqual([
      { chunkId: "c1", fileId: "1", fileName: "a.xlsx", chunkIndex: 3 },
    ])
  })

  test("returns nothing without querying when no file belongs to the workspace", async () => {
    mockFindManyAiFile.mockResolvedValueOnce([])

    await expect(
      aiFileService.findChunksContaining({
        workspaceId,
        fileIds: ["9"],
        text: "x",
      }),
    ).resolves.toEqual([])
    expect(mockFindChunksContaining).not.toHaveBeenCalled()
  })

  test("returns nothing for blank text", async () => {
    mockFindManyAiFile.mockResolvedValueOnce([{ id: "1", name: "a" }] as never)

    await expect(
      aiFileService.findChunksContaining({
        workspaceId,
        fileIds: ["1"],
        text: "   ",
      }),
    ).resolves.toEqual([])
    expect(mockFindChunksContaining).not.toHaveBeenCalled()
  })
})

describe("aiFileService.findManyByIds", () => {
  test("drops ids that are not numeric before querying", async () => {
    mockFindManyAiFile.mockResolvedValueOnce([])

    await aiFileService.findManyByIds({ workspaceId, ids: ["1", "abc", "2"] })

    expect(mockFindManyAiFile).toHaveBeenCalledWith({
      where: { workspaceId, id: { in: ["1", "2"] } },
    })
  })

  test("does not query when no id is numeric", async () => {
    await expect(
      aiFileService.findManyByIds({ workspaceId, ids: ["abc"] }),
    ).resolves.toEqual([])
    expect(mockFindManyAiFile).not.toHaveBeenCalled()
  })
})

describe("aiFileService.markProcessingRunFailed", () => {
  test("rejects an unknown error code without writing", async () => {
    await expect(
      aiFileService.markProcessingRunFailed({
        aiFileId: "file-1",
        workspaceId,
        runId: "run-1",
        code: "boom" as never,
      }),
    ).rejects.toThrow()
    expect(mockFinishProcessingRun).not.toHaveBeenCalled()
  })
})

describe("aiFileService.findWithProcessing chunking parameters and positions", () => {
  const stored = (overrides: Record<string, unknown>) => ({
    id: "file-1",
    path: "p",
    workspaceId,
    chunking: null,
    chunkingConfig: null,
    processingRun: null,
    aiEmbeddings: [],
    ...overrides,
  })

  test("reports the defaults when nothing is stored", async () => {
    mockFindFirstAiFile.mockResolvedValueOnce(stored({}))

    const file = await aiFileService.findWithProcessing({
      where: { id: "file-1", workspaceId },
    })

    expect(file?.chunkingConfig).toEqual({
      strategy: "auto",
      chunkSize: 1000,
      overlapSize: 200,
      tabularHeaderRow: 1,
      isDefault: true,
    })
  })

  test("reports stored parameters merged with the defaults", async () => {
    mockFindFirstAiFile.mockResolvedValueOnce(
      stored({ chunkingConfig: { chunkSize: 500 } }),
    )

    const file = await aiFileService.findWithProcessing({
      where: { id: "file-1", workspaceId },
    })

    expect(file?.chunkingConfig).toMatchObject({
      chunkSize: 500,
      overlapSize: 200,
      isDefault: false,
    })
  })

  test.each([
    ["no chunks", [], false],
    [
      "every chunk numbered",
      [{ id: "1", status: "success", chunkIndex: 0 }],
      false,
    ],
    [
      "some chunks unnumbered",
      [
        { id: "1", status: "success", chunkIndex: 0 },
        { id: "2", status: "success", chunkIndex: null },
      ],
      true,
    ],
    [
      "all chunks unnumbered",
      [{ id: "1", status: "success", chunkIndex: null }],
      true,
    ],
  ])("indexOutdated with %s", async (_label, aiEmbeddings, expected) => {
    mockFindFirstAiFile.mockResolvedValueOnce(stored({ aiEmbeddings }))

    const file = await aiFileService.findWithProcessing({
      where: { id: "file-1", workspaceId },
    })

    expect(file?.indexOutdated).toBe(expected)
  })
})

describe("aiFileService.findWithProcessing derived fields", () => {
  const chunking = (strategy: string, chunkerVersion: number) => ({
    strategy,
    chunkerVersion,
    chunkSize: 1000,
    overlapSize: 0,
    chunkCount: 1,
    processedAt: "2026-10-24T00:00:00.000Z",
  })
  const embedding = [{ id: "e1", status: "success" }]

  test.each([
    ["no metadata but chunks exist", null, embedding, true],
    ["no metadata and no chunks", null, [], false],
    ["an older chunker version", chunking("tabular", 1), embedding, true],
    ["the current chunker version", chunking("prose", 1), embedding, false],
    ["malformed metadata", { strategy: "tabular" }, embedding, true],
  ])("chunkingOutdated with %s", async (_label, stored, aiEmbeddings, expected) => {
    mockFindFirstAiFile.mockResolvedValueOnce({
      id: "file-1",
      path: "p",
      workspaceId,
      chunking: stored,
      processingRun: null,
      aiEmbeddings,
    })

    const file = await aiFileService.findWithProcessing({
      where: { id: "file-1", workspaceId },
    })

    expect(file?.chunkingOutdated).toBe(expected)
  })

  test.each([
    ["embedded before the key existed", null, "own", false],
    [
      "embedded with the current model",
      "openai:text-embedding-ada-002",
      "own",
      false,
    ],
    ["embedded with another model", "gemini:gemini-embedding-001", "own", true],
    ["no provider can embed now", "gemini:gemini-embedding-001", "none", false],
  ])("embeddingOutdated when %s", async (_label, key, kind, expected) => {
    if (kind === "none") {
      mockGetEmbeddingAvailability.mockResolvedValueOnce({ kind: "none" })
    }
    mockFindFirstAiFile.mockResolvedValueOnce({
      id: "file-1",
      path: "p",
      workspaceId,
      chunking: null,
      processingRun: null,
      embeddingModelKey: key,
      aiEmbeddings: embedding,
    })

    const file = await aiFileService.findWithProcessing({
      where: { id: "file-1", workspaceId },
    })

    expect(file?.embeddingOutdated).toBe(expected)
    expect(file?.embeddingTarget).toEqual(
      kind === "none"
        ? null
        : {
            provider: "openai",
            model: "text-embedding-ada-002",
            aiPlatform: false,
          },
    )
  })

  describe("processingRun.stale", () => {
    const NOW = new Date("2026-10-24T12:00:00.000Z")
    const HOUR = 60 * 60 * 1000
    const iso = (offsetMs: number) =>
      new Date(NOW.getTime() + offsetMs).toISOString()

    const readRun = async (run: Record<string, unknown>) => {
      mockFindFirstAiFile.mockResolvedValueOnce({
        id: "file-1",
        path: "p",
        workspaceId,
        chunking: null,
        processingRun: {
          id: "run-1",
          status: "processing",
          error: null,
          queuedAt: iso(-3 * HOUR),
          startedAt: null,
          heartbeatAt: null,
          finishedAt: null,
          ...run,
        },
        aiEmbeddings: [],
      })
      const file = await aiFileService.findWithProcessing({
        where: { id: "file-1", workspaceId },
      })
      return file?.processingRun
    }

    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(NOW)
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    test("uses heartbeatAt when present", async () => {
      expect((await readRun({ heartbeatAt: iso(-HOUR + 1) }))?.stale).toBe(
        false,
      )
      expect((await readRun({ heartbeatAt: iso(-HOUR - 1) }))?.stale).toBe(true)
    })

    test("falls back to queuedAt without a heartbeat", async () => {
      expect(
        (await readRun({ status: "queued", queuedAt: iso(-HOUR + 1) }))?.stale,
      ).toBe(false)
      expect(
        (await readRun({ status: "queued", queuedAt: iso(-HOUR - 1) }))?.stale,
      ).toBe(true)
    })

    test("is never stale once finished", async () => {
      expect(
        (await readRun({ status: "success", finishedAt: iso(-2 * HOUR) }))
          ?.stale,
      ).toBe(false)
    })

    test("reads malformed jsonb as null with a warning", async () => {
      expect(await readRun({ status: "unknown-status" })).toBeNull()
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        { aiFileId: "file-1" },
        "Invalid AI file processing run",
      )
    })
  })
})

describe("aiFileService.delete", () => {
  test("deletes storage, embeddings, and the row, then audits", async () => {
    await aiFileService.delete({ workspaceId, id: "file-1" })

    expect(mockDeleteObject).toHaveBeenCalledWith(
      "workspaces/workspace-1/ai-files/file-1",
    )
    expect(lastAuditDetail()).toBe("deleted a Knowledge (#file-1)")
  })

  test("is refused for a file a template installed with deletion disallowed", async () => {
    mockAssertDeletable.mockRejectedValueOnce(
      Object.assign(new Error("locked"), {
        code: "templateAllowDeleteViolation",
      }),
    )

    await expect(
      aiFileService.delete({ workspaceId, id: "file-1" }),
    ).rejects.toMatchObject({ code: "templateAllowDeleteViolation" })

    expect(mockAssertDeletable).toHaveBeenCalledWith({
      workspaceId,
      resourceKind: "aiFile",
      resourceIds: ["file-1"],
    })
    expect(mockDeleteObject).not.toHaveBeenCalled()
  })

  test("swallows a storage failure instead of throwing", async () => {
    mockDeleteObject.mockRejectedValueOnce(new Error("s3 unavailable"))

    await expect(
      aiFileService.delete({ workspaceId, id: "file-1" }),
    ).resolves.toBeUndefined()

    expect(mockLoggerWarn).toHaveBeenCalled()
    expect(dispatchAuditRecord).not.toHaveBeenCalled()
  })

  test("throws when the file does not belong to the workspace", async () => {
    mockFindOrFail.mockRejectedValueOnce(
      new Error("AIFile with id file-1 not found"),
    )

    await expect(
      aiFileService.delete({ workspaceId: "other-workspace", id: "file-1" }),
    ).rejects.toThrow("AIFile with id file-1 not found")
  })

  test("does not log the legacy AI Agent knowledge base message", async () => {
    await aiFileService.create(workspaceId, {
      name: "manual.pdf",
      path: "workspaces/workspace-1/ai-files/uploaded.pdf",
      mimeType: "application/pdf",
      size: 456,
    })
    await aiFileService.delete({ workspaceId, id: "file-1" })

    for (const call of dispatchAuditRecord.mock.calls) {
      expect(call[0].detail).not.toContain(
        "updated the AI Agent knowledge base",
      )
    }
  })
})

describe("aiFileService.listWithEmbeddingStatus", () => {
  test("maps status precedence: error beats pending beats success", async () => {
    mockFindManyAiFile.mockResolvedValue([
      {
        id: "file-error",
        createdAt: new Date(),
        updatedAt: new Date(),
        workspaceId,
        mimeType: "application/pdf",
        size: 1,
        name: "error.pdf",
        path: "p1",
        aiEmbeddings: [
          { id: "e1", status: "success" },
          { id: "e2", status: "error" },
        ],
      },
      {
        id: "file-pending",
        createdAt: new Date(),
        updatedAt: new Date(),
        workspaceId,
        mimeType: "application/pdf",
        size: 1,
        name: "pending.pdf",
        path: "p2",
        aiEmbeddings: [{ id: "e3", status: "pending" }],
      },
      {
        id: "file-success",
        createdAt: new Date(),
        updatedAt: new Date(),
        workspaceId,
        mimeType: "application/pdf",
        size: 1,
        name: "success.pdf",
        path: "p3",
        aiEmbeddings: [{ id: "e4", status: "success" }],
      },
      {
        id: "file-empty",
        createdAt: new Date(),
        updatedAt: new Date(),
        workspaceId,
        mimeType: "application/pdf",
        size: 1,
        name: "empty.pdf",
        path: "p4",
        aiEmbeddings: [],
      },
    ])

    const result = await aiFileService.listWithEmbeddingStatus({ workspaceId })

    expect(result.find((f) => f.id === "file-error")?.processingStatus).toBe(
      "error",
    )
    expect(result.find((f) => f.id === "file-pending")?.processingStatus).toBe(
      "processing",
    )
    expect(result.find((f) => f.id === "file-success")?.processingStatus).toBe(
      "success",
    )
    expect(result.find((f) => f.id === "file-empty")?.processingStatus).toBe(
      "pending",
    )
    expect(mockGetPresignedDownload).toHaveBeenCalledTimes(4)
  })
})

describe("aiFileService.markChunked", () => {
  const input = {
    aiFileId: "file-1",
    workspaceId,
    chunking: {
      strategy: "tabular" as const,
      chunkerVersion: 1,
      chunkSize: 1000,
      overlapSize: 0,
      chunkCount: 2,
      processedAt: "2026-10-24T00:00:00.000Z",
    },
  }

  test("validates then delegates the workspace-scoped update to the repository", async () => {
    await aiFileService.markChunked(input)

    expect(mockMarkChunked).toHaveBeenCalledWith(input)
  })

  test("rejects invalid metadata without calling the repository", async () => {
    await expect(
      aiFileService.markChunked({
        ...input,
        chunking: { ...input.chunking, processedAt: "not-an-iso-date" },
      }),
    ).rejects.toThrow()

    expect(mockMarkChunked).not.toHaveBeenCalled()
  })

  test("rejects unknown metadata fields without calling the repository", async () => {
    const withUnknownField = { ...input.chunking, unexpected: true }

    await expect(
      aiFileService.markChunked({ ...input, chunking: withUnknownField }),
    ).rejects.toThrow()

    expect(mockMarkChunked).not.toHaveBeenCalled()
  })
})
