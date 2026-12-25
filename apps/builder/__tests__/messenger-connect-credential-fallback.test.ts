// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findOwnerApp: vi.fn(),
}))

type Fallback = (input: {
  session: { requestContext?: unknown }
  ownerId: string
}) => Promise<boolean>
const captured: { fallback?: Fallback } = {}

vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business", () => ({
  messengerIntegrationService: { findByInboxId: vi.fn() },
  platformCredentialService: { findOwnerApp: mocks.findOwnerApp },
}))
vi.mock("@/features/integration-messenger/lib/messenger-follow-ups", () => ({
  runMessengerFollowUps: vi.fn(),
}))
vi.mock("@/features/channel-connect/lib/connect-session-candidate", () => ({
  connectSessionCandidate: vi.fn((props: { credentialFallback: Fallback }) => {
    captured.fallback = props.credentialFallback
    return Promise.resolve({ kind: "outcome" })
  }),
}))

const { connectMessengerPage } = await import(
  "@/features/integration-messenger/actions/connect-page"
)

const systemUserSession = {
  requestContext: { kind: "messengerSystemUserToken" },
}

beforeEach(async () => {
  vi.clearAllMocks()
  await connectMessengerPage({ pageId: "p", sessionId: "s", userId: "u" })
})

describe("Messenger connect credential fallback", () => {
  test("a System User session accepts an owner whose only Meta app is their own", async () => {
    mocks.findOwnerApp.mockResolvedValue({ id: "cred-own" })

    await expect(
      captured.fallback?.({ session: systemUserSession, ownerId: "owner-1" }),
    ).resolves.toBe(true)
    expect(mocks.findOwnerApp).toHaveBeenCalledWith({ ownerId: "owner-1" })
  })

  test("an OAuth session never gets it, and no own app is refused", async () => {
    mocks.findOwnerApp.mockResolvedValue({ id: "cred-own" })
    await expect(
      captured.fallback?.({ session: {}, ownerId: "owner-1" }),
    ).resolves.toBe(false)
    expect(mocks.findOwnerApp).not.toHaveBeenCalled()

    mocks.findOwnerApp.mockResolvedValue(undefined)
    await expect(
      captured.fallback?.({ session: systemUserSession, ownerId: "owner-1" }),
    ).resolves.toBe(false)
  })
})
