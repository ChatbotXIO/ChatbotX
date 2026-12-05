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

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: async () => ({
    create: mockRepositoryCreate,
    createWithAttachments: vi.fn(),
  }),
  flowRepository: { existsInWorkspace: mockFlowExists },
  mediaLibraryFileRepository: { findByPath: vi.fn(), findById: vi.fn() },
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
const { VoiceSendNotSupportedError } = await import("../src/errors")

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

describe("createOutgoing voice guard", () => {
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
  })

  test.each([
    "api",
    "inbox",
  ] as const)("a %s send into a voice conversation is refused before any row exists", async (sendFrom) => {
    await expect(send("voice", sendFrom)).rejects.toBeInstanceOf(
      VoiceSendNotSupportedError,
    )
    expect(mockRepositoryCreate).not.toHaveBeenCalled()
    expect(mockChatQueueAdd).not.toHaveBeenCalled()
  })

  test("the error carries the typed code and status", async () => {
    await expect(send("voice", "api")).rejects.toMatchObject({
      code: "VOICE_SEND_NOT_SUPPORTED",
      httpStatusCode: 422,
    })
  })

  test("a bot/automation send (no sendFrom) into voice is not refused", async () => {
    await expect(send("voice")).resolves.toBeDefined()
    expect(mockRepositoryCreate).toHaveBeenCalled()
  })

  test("an api send on another channel is unaffected", async () => {
    await expect(send("messenger", "api")).resolves.toBeDefined()
    expect(mockRepositoryCreate).toHaveBeenCalled()
  })

  test.each([
    "api",
    "inbox",
  ] as const)("a manual %s flow send into a voice conversation is refused and no flow is enqueued", async (sendFrom) => {
    mockFlowExists.mockResolvedValue(true)
    await expect(sendFlow("voice", sendFrom)).rejects.toBeInstanceOf(
      VoiceSendNotSupportedError,
    )
    expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    expect(mockRecordReply).not.toHaveBeenCalled()
  })

  test("a bot/automation flow send (no sendFrom) into voice is not refused", async () => {
    mockFlowExists.mockResolvedValue(true)
    await expect(sendFlow("voice")).resolves.toBeNull()
    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "sendFlow",
      expect.objectContaining({
        data: expect.objectContaining({ flowId: "flow-1" }),
      }),
    )
  })
})
