import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByProviderSourceId: vi.fn(),
  recordAuthSaved: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {
    findByProviderSourceId: mocks.findByProviderSourceId,
  },
}))
vi.mock("../src/connection/state-service", () => ({
  connectionStateService: { recordAuthSaved: mocks.recordAuthSaved },
}))
vi.mock("../src/logger", () => ({ logger: { warn: mocks.warn } }))

const { recordRefreshedAuth } = await import(
  "../src/connection/record-refreshed-auth"
)
const { InvalidConnectionTransitionException } = await import(
  "../src/connection/state"
)

const input = {
  workspaceId: "ws-1",
  provider: "messenger" as const,
  sourceId: "page-1",
  auth: { authType: "none" } as never,
}
const tx = { kind: "tx" } as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findByProviderSourceId.mockResolvedValue({
    id: "conn-1",
    status: "connected",
  })
})

describe("recordRefreshedAuth", () => {
  test("without a transaction a failed projection is only logged, as before", async () => {
    mocks.recordAuthSaved.mockRejectedValue(new Error("sql"))

    await expect(recordRefreshedAuth(input)).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalled()
  })

  test("inside a transaction a refused transition is harmless", async () => {
    mocks.recordAuthSaved.mockRejectedValue(
      new InvalidConnectionTransitionException("needs_reauth", "auth.saved"),
    )

    await expect(recordRefreshedAuth({ ...input, tx })).resolves.toBeUndefined()
  })

  test("inside a transaction any other failure is rethrown, so the token write cannot silently roll back", async () => {
    mocks.recordAuthSaved.mockRejectedValue(
      new Error("current transaction is aborted"),
    )

    await expect(recordRefreshedAuth({ ...input, tx })).rejects.toThrow(
      "aborted",
    )
  })
})
