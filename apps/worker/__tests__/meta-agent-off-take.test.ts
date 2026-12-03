import { beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveAutoTake: vi.fn(),
  flagThreadForPerson: vi.fn(),
  findByUncached: vi.fn(),
  loggerInfo: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  resolveAutoTake: mocks.resolveAutoTake,
  flagThreadForPerson: mocks.flagThreadForPerson,
  contactInboxService: { findByUncached: mocks.findByUncached },
}))
vi.mock("../src/meta-business-agent/routing", () => ({
  metaBusinessAgentWorkerRequest: (ref: {
    workspaceId: string
    inboxId: string
  }) => ({ workspaceId: ref.workspaceId, inboxId: ref.inboxId, gateway: "gw" }),
  routingRefreshPorts: { name: "ports" },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info: mocks.loggerInfo, warn: vi.fn(), error: vi.fn() },
}))

const { authorizeAgentOffTake } = await import(
  "../src/meta-business-agent/agent-off-take"
)

const CUSTOMER_AT = new Date("2026-10-01T09:00:00.000Z")
const evidence = {
  role: "customer_service",
  source: "metaEvent",
  observedAt: new Date("2026-10-01T08:00:00.000Z"),
} as const
const input = {
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  contactInboxId: "ci-1",
  messageId: "msg-1",
  customerMessageAt: CUSTOMER_AT,
  evidence,
}
const row = {
  id: "ci-1",
  aiReplyWatchOutcome: null,
  aiReplyWatchGeneration: null,
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findByUncached.mockResolvedValue(row)
  mocks.flagThreadForPerson.mockResolvedValue(true)
})

test("asks the one gate with the worker request, the routing ports, the evidence and the customer's message time", async () => {
  mocks.resolveAutoTake.mockResolvedValue({
    take: true,
    reason: "aiAgentOwner",
    isFlagged: false,
  })

  await expect(authorizeAgentOffTake(input)).resolves.toBe(true)

  expect(mocks.resolveAutoTake).toHaveBeenCalledExactlyOnceWith({
    request: { workspaceId: "ws-1", inboxId: "inbox-1", gateway: "gw" },
    ports: { name: "ports" },
    evidence,
    customerMessageAt: CUSTOMER_AT,
  })
  expect(mocks.flagThreadForPerson).not.toHaveBeenCalled()
})

test.each([
  "noEvidence",
  "staleEvidence",
  "aiAgentOwner",
])("an owner the rule allows (%s) is taken", async (reason) => {
  mocks.resolveAutoTake.mockResolvedValue({
    take: true,
    reason,
    isFlagged: false,
  })

  await expect(authorizeAgentOffTake(input)).resolves.toBe(true)
})

test("a clear other owner is not taken and not flagged (a person can still use Take over)", async () => {
  mocks.resolveAutoTake.mockResolvedValue({
    take: false,
    reason: "otherOwner",
    isFlagged: false,
  })

  await expect(authorizeAgentOffTake(input)).resolves.toBe(false)

  expect(mocks.flagThreadForPerson).not.toHaveBeenCalled()
  expect(mocks.findByUncached).not.toHaveBeenCalled()
  expect(mocks.loggerInfo).toHaveBeenCalledWith(
    expect.objectContaining({ reason: "otherOwner", isFlagged: false }),
    expect.any(String),
  )
})

test.each([
  "noTakeRole",
  "suspended",
  "snapshotUnavailable",
])("a take that evidence allows but ChatbotX's own routing state blocks (%s) is not taken and the thread is flagged for a person", async (reason) => {
  mocks.resolveAutoTake.mockResolvedValue({
    take: false,
    reason,
    isFlagged: true,
  })

  await expect(authorizeAgentOffTake(input)).resolves.toBe(false)

  expect(mocks.findByUncached).toHaveBeenCalledExactlyOnceWith({
    where: { id: "ci-1", inboxId: "inbox-1" },
  })
  expect(mocks.flagThreadForPerson).toHaveBeenCalledExactlyOnceWith({
    workspaceId: "ws-1",
    contactInboxId: "ci-1",
    contactInbox: row,
    messageId: "msg-1",
    messageAt: CUSTOMER_AT,
  })
})

test("a thread that is gone is not flagged", async () => {
  mocks.resolveAutoTake.mockResolvedValue({
    take: false,
    reason: "noTakeRole",
    isFlagged: true,
  })
  mocks.findByUncached.mockResolvedValue(undefined)

  await expect(authorizeAgentOffTake(input)).resolves.toBe(false)

  expect(mocks.flagThreadForPerson).not.toHaveBeenCalled()
})

test("a failure of the gate rethrows, so the take-back job retries instead of dropping the message", async () => {
  mocks.resolveAutoTake.mockRejectedValue(new Error("db down"))

  await expect(authorizeAgentOffTake(input)).rejects.toThrow("db down")
})
