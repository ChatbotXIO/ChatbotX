import { integration as messenger } from "@chatbotx.io/integration-messenger"
import { integration as whatsapp } from "@chatbotx.io/integration-whatsapp"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

// Runs the real WhatsApp and Messenger typing handlers against a Meta API that
// accepts every call, so only the channel definition decides whether a refresh
// job follows the first indicator.
const mocks = vi.hoisted(() => ({
  chatQueueAdd: vi.fn(async () => undefined),
  resolveIntegrationContextFromContactInbox: vi.fn(),
  fetch: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
  return { ...actual, chatQueue: { add: mocks.chatQueueAdd } }
})
vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    findLastIncomingMessageSourceId: vi.fn(async () => "wamid.incoming"),
  },
  contactInboxService: {},
  contactService: {},
}))
vi.mock("@chatbotx.io/database/client", () => ({ db: {}, eq: vi.fn() }))
vi.mock("../src/services/integrations", () => ({
  allIntegrations: { messenger, whatsapp },
  resolveIntegrationContextFromContactInbox:
    mocks.resolveIntegrationContextFromContactInbox,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

const { showTyping } = await import("../src/chat/typing-indicator-schedule")

const auth = {
  tokens: { accessToken: "token" },
  clientSecret: "secret",
  metadata: { phoneNumber: { id: "phone-1" } },
}

const typingFor = (channel: "messenger" | "whatsapp") =>
  ({
    conversation: { id: "conv-1", workspaceId: "ws-1" },
    contactInbox: { id: "ci-1", channel, sourceId: "contact-1" },
    typing: true,
    seconds: 40,
    expiresAt: Date.now() + 40_000,
  }) as unknown as Parameters<typeof showTyping>[0]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.fetch.mockImplementation(
    async () =>
      new Response(JSON.stringify({ success: true, recipient_id: "c-1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  )
  vi.stubGlobal("fetch", mocks.fetch)
})

afterEach(() => vi.unstubAllGlobals())

describe("typing refresh by channel", () => {
  test("WhatsApp shows typing once: Meta ignores a repeat on a read message", async () => {
    mocks.resolveIntegrationContextFromContactInbox.mockResolvedValue({
      integration: whatsapp,
      ctx: { auth },
    })

    await showTyping(typingFor("whatsapp"))

    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(mocks.chatQueueAdd).not.toHaveBeenCalled()
  })

  test("Messenger refreshes typing before it lapses", async () => {
    mocks.resolveIntegrationContextFromContactInbox.mockResolvedValue({
      integration: messenger,
      ctx: { auth },
    })

    await showTyping(typingFor("messenger"))

    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(mocks.chatQueueAdd).toHaveBeenCalledTimes(1)
  })
})
