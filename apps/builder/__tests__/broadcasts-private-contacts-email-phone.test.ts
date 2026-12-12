// @vitest-environment node
import { describe, expect, test, vi } from "vitest"

type Handler = (args: {
  input: Record<string, unknown>
  context: { workspaceMember: { permissions: { emailAndPhone: boolean } } }
}) => Promise<unknown>

const { authorizedAPI, mocks } = vi.hoisted(() => {
  const state: { handlers: Handler[] } = { handlers: [] }
  const procedure = {
    route: vi.fn(() => procedure),
    input: vi.fn(() => procedure),
    output: vi.fn(() => procedure),
    use: vi.fn(() => procedure),
    handler: vi.fn((handler: Handler) => {
      state.handlers.push(handler)
      return { handler }
    }),
  }
  return {
    authorizedAPI: procedure,
    mocks: { state, listContactsPage: vi.fn() },
  }
})

vi.mock("@/orpc", () => ({ authorizedAPI }))
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: vi.fn(),
}))
vi.mock("@/features/contacts/permissions", () => ({
  canViewContactEmailAndPhone: (permissions: { emailAndPhone: boolean }) =>
    permissions.emailAndPhone,
}))
vi.mock("@chatbotx.io/analytics", () => ({ broadcastAnalyticsService: {} }))
vi.mock("@chatbotx.io/business", () => ({
  broadcastService: { listContactsPage: mocks.listContactsPage },
}))

await import("@/features/broadcasts/api/private")

// The handler registered for the contacts route is the one that calls
// `listContactsPage`; find it by behavior.
const input = {
  workspaceId: "ws-1",
  broadcastId: "b-1",
  eventType: "message:sent",
  page: 1,
  perPage: 20,
}

describe("private broadcast contacts list and email/phone", () => {
  test.each([
    [true, true],
    [false, false],
  ])("emailAndPhone=%s passes canViewEmailAndPhone=%s", async (emailAndPhone, expected) => {
    mocks.listContactsPage.mockResolvedValue({
      data: [],
      total: 0,
      pageCount: 0,
    })
    for (const handler of mocks.state.handlers) {
      mocks.listContactsPage.mockClear()
      try {
        await handler({
          input,
          context: { workspaceMember: { permissions: { emailAndPhone } } },
        })
      } catch {
        // other handlers need inputs this test does not provide
      }
      if (mocks.listContactsPage.mock.calls.length > 0) {
        expect(mocks.listContactsPage).toHaveBeenCalledWith(
          expect.objectContaining({ canViewEmailAndPhone: expected }),
        )
        return
      }
    }
    throw new Error("contacts handler not found")
  })
})
