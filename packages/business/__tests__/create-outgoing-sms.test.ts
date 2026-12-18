// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mockMarkAgentReplied = vi.fn()
const mockUpdateTracking = vi.fn()
const mockRepositoryCreate = vi.fn()
const mockChatQueueAdd = vi.fn()
const mockIntegrationQueueAdd = vi.fn()
const mockFlowExists = vi.fn()
const mockFindForAgent = vi.fn()
const mockWorkspaceFind = vi.fn()
const mockEmit = vi.fn()
const mockLoggerError = vi.fn()
const mockRecordReply = vi.fn()
const mockQueueMessageCreatedEvent = vi.fn()
const mockFindSmsOptIn = vi.fn()
const mockFindMediaByPath = vi.fn()
const mockFindMediaByIds = vi.fn()

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: async () => ({
    create: mockRepositoryCreate,
    createWithAttachments: vi.fn(),
  }),
  fileRepository: { listMessageAttachmentUploads: vi.fn(async () => []) },
  flowRepository: { existsInWorkspace: mockFlowExists },
  mediaLibraryFileRepository: {
    findByPath: mockFindMediaByPath,
    findById: vi.fn(),
    findByIds: mockFindMediaByIds,
  },
}))

vi.mock("@chatbotx.io/filesystem", () => ({
  guessFileTypeFromMimeType: vi.fn(() => "image"),
  pathJoin: (...parts: string[]) => parts.join("/"),
  uploader: { copyObject: vi.fn(), getPresignedDownload: vi.fn() },
  uploadMultipleFiles: vi.fn(async () => []),
}))

vi.mock("@chatbotx.io/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/utils")>()
  return { ...actual, createId: () => "generated-id" }
})

vi.mock("@chatbotx.io/event-bus", () => ({ emit: mockEmit }))

vi.mock("@chatbotx.io/worker-config", () => ({
  ChatJobAction: {
    sendChannelMessage: "sendChannelMessage",
    checkOutboundAutomatedResponse: "checkOutboundAutomatedResponse",
  },
  chatQueue: { add: mockChatQueueAdd },
  IntegrationJobAction: { sendFlow: "sendFlow" },
  integrationQueue: { add: mockIntegrationQueueAdd },
}))

vi.mock("../src/logger", () => ({
  logger: { error: mockLoggerError, warn: vi.fn(), info: vi.fn() },
}))

vi.mock("../src/conversation-participant/service", () => ({
  conversationParticipantService: { recordReply: mockRecordReply },
}))

vi.mock("../src/contact/service", () => ({
  contactService: { findSmsOptIn: mockFindSmsOptIn },
}))

vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: { updateTracking: mockUpdateTracking },
}))

vi.mock("../src/conversation/service", () => ({
  conversationService: {
    markAgentReplied: mockMarkAgentReplied,
    findOrCreate: vi.fn(),
  },
}))

vi.mock("../src/workspace/service", () => ({
  workspaceService: { find: mockWorkspaceFind },
}))

vi.mock("../src/working-hours/service", () => ({
  workingHoursService: {
    findForAgent: mockFindForAgent,
    findDateOverridesFor: vi.fn(async () => new Map()),
  },
}))

vi.mock("../src/product-message/service", () => ({
  productMessageService: { prepareOutgoing: vi.fn() },
}))

vi.mock("../src/platform/settings", () => ({
  resolveTenantSettings: async () => ({ storageUrl: "https://s.example.com" }),
}))

vi.mock("../src/platform/realtime-broadcast", () => ({
  publishToWorkspaceParty: vi.fn(),
  queueMessageCreatedEvent: mockQueueMessageCreatedEvent,
}))

vi.mock("../src/utils", () => ({
  getPublicFileUrl: (path: string, base: string) => `${base}/${path}`,
}))

const { createOutgoing } = await import("../src/message/create-outgoing")
const { SmsOptInRequiredError } = await import("../src/errors")

const conversation = { id: "conv-1", workspaceId: "ws-1", contactId: "c-1" }
const contactInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  contactId: "c-1",
  channel: "messenger",
}
const user = { id: "user-1" }

const awaitingSince = new Date("2026-10-19T02:00:00.000Z")
const _claim = {
  closedAwaitingSince: awaitingSince,
  isFirstResponse: true,
  assignedUserId: null,
  assignedUserAt: null,
}

const send = (channel: string, sendFrom?: "api" | "inbox") =>
  createOutgoing({
    conversation: conversation as never,
    contactInbox: { ...contactInbox, channel } as never,
    input: { text: "hi" },
    user: user as never,
    sendFrom: sendFrom as never,
  })

const sendFlow = (channel: string, sendFrom?: "api" | "inbox") =>
  createOutgoing({
    conversation: conversation as never,
    contactInbox: { ...contactInbox, channel } as never,
    input: { flowId: "flow-1" } as never,
    user: user as never,
    sendFrom: sendFrom as never,
  })

describe("createOutgoing SMS consent gate", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mockUpdateTracking.mockResolvedValue(null)
    mockRepositoryCreate.mockImplementation((input: { createdAt: Date }) =>
      Promise.resolve({ id: "msg-1", ...input, updatedAt: input.createdAt }),
    )
    mockChatQueueAdd.mockResolvedValue(undefined)
    mockIntegrationQueueAdd.mockResolvedValue(undefined)
    mockMarkAgentReplied.mockResolvedValue(null)
    mockFindForAgent.mockResolvedValue(null)
    mockWorkspaceFind.mockResolvedValue({ id: "ws-1", timezone: "UTC" })
    mockFindSmsOptIn.mockResolvedValue(false)
  })

  test("inbox send to a non-opted-in SMS contact throws SMS_OPT_IN_REQUIRED and writes no row", async () => {
    await expect(send("sms", "inbox")).rejects.toBeInstanceOf(
      SmsOptInRequiredError,
    )
    await expect(send("sms", "inbox")).rejects.toMatchObject({
      code: "SMS_OPT_IN_REQUIRED",
      httpStatusCode: 422,
    })
    expect(mockFindSmsOptIn).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "c-1",
    })
    expect(mockRepositoryCreate).not.toHaveBeenCalled()
    expect(mockChatQueueAdd).not.toHaveBeenCalled()
  })

  test("api sendFlow to a non-opted-in SMS contact is refused", async () => {
    mockFlowExists.mockResolvedValue(true)
    await expect(sendFlow("sms", "api")).rejects.toBeInstanceOf(
      SmsOptInRequiredError,
    )
    expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    expect(mockRecordReply).not.toHaveBeenCalled()
  })

  test("opted-in contact passes", async () => {
    mockFindSmsOptIn.mockResolvedValue(true)
    await expect(send("sms", "inbox")).resolves.toBeDefined()
    expect(mockRepositoryCreate).toHaveBeenCalled()
  })

  test("bot send (no sendFrom) is not checked here", async () => {
    await expect(send("sms")).resolves.toBeDefined()
    expect(mockFindSmsOptIn).not.toHaveBeenCalled()
    expect(mockRepositoryCreate).toHaveBeenCalled()
  })

  test("another channel never reads consent", async () => {
    await expect(send("messenger", "api")).resolves.toBeDefined()
    expect(mockFindSmsOptIn).not.toHaveBeenCalled()
  })
})

describe("createOutgoing SMS attachments", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mockUpdateTracking.mockResolvedValue(null)
    mockRepositoryCreate.mockImplementation((input: { createdAt: Date }) =>
      Promise.resolve({ id: "msg-1", ...input, updatedAt: input.createdAt }),
    )
    mockFindForAgent.mockResolvedValue(null)
    mockWorkspaceFind.mockResolvedValue({ id: "ws-1", timezone: "UTC" })
    mockFindSmsOptIn.mockResolvedValue(true)
  })

  const sendWith = (channel: string, input: Record<string, unknown>) =>
    createOutgoing({
      conversation: conversation as never,
      contactInbox: { ...contactInbox, channel } as never,
      input: input as never,
      user: user as never,
      sendFrom: "api",
    })

  const pdf = new File(["%PDF"], "invoice.pdf", { type: "application/pdf" })

  test("a PDF with text is refused before any row exists", async () => {
    await expect(
      sendWith("sms", { text: "here is your invoice", files: [pdf] }),
    ).rejects.toMatchObject({
      code: "SMS_ATTACHMENTS_NOT_SUPPORTED",
      httpStatusCode: 422,
    })
    expect(mockRepositoryCreate).not.toHaveBeenCalled()
    expect(mockChatQueueAdd).not.toHaveBeenCalled()
  })

  test("a media library file reference is refused", async () => {
    mockFindMediaByPath.mockResolvedValue({
      id: "mf-1",
      path: "a/b.pdf",
      mimeType: "application/pdf",
    })
    await expect(
      sendWith("sms", {
        text: "hi",
        mediaFile: { path: "a/b.pdf", mimeType: "application/pdf", size: 4 },
      }),
    ).rejects.toMatchObject({ code: "SMS_ATTACHMENTS_NOT_SUPPORTED" })
    expect(mockRepositoryCreate).not.toHaveBeenCalled()
  })

  test("a file in attachments is refused", async () => {
    mockFindMediaByIds.mockResolvedValue([
      {
        id: "mf-1",
        name: "b.pdf",
        path: "a/b.pdf",
        mimeType: "application/pdf",
        size: 4,
      },
    ])
    await expect(
      sendWith("sms", { text: "hi", attachments: [{ mediaFileId: "mf-1" }] }),
    ).rejects.toMatchObject({ code: "SMS_ATTACHMENTS_NOT_SUPPORTED" })
    expect(mockRepositoryCreate).not.toHaveBeenCalled()
  })

  test("text alone still sends", async () => {
    await expect(sendWith("sms", { text: "hi" })).resolves.toBeDefined()
    expect(mockRepositoryCreate).toHaveBeenCalled()
  })
})
