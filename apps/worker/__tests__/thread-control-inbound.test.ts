import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  recordInboundDelivery: vi.fn(),
  readLiveness: vi.fn(),
}))
const gateway = vi.hoisted(() => ({ name: "worker-gateway" }))

vi.mock("@chatbotx.io/business", () => ({
  threadControlService: { recordInboundDelivery: mocks.recordInboundDelivery },
  metaBusinessAgentService: { readLiveness: mocks.readLiveness },
  aiHandoverSettingsService: {},
}))
vi.mock("../src/lib/meta-business-agent-gateway", () => ({
  metaBusinessAgentGateway: gateway,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

const { recordInboundThreadControl } = await import(
  "../src/integration/handlers/thread-control-inbound"
)

const record = (channel: string, threadControl: object = {}) =>
  recordInboundThreadControl({
    inbox: { id: "inbox-1", workspaceId: "ws-1", channel },
    contactInbox: { id: "ci-1" },
    conversationId: "conv-1",
    threadControl: { delivery: "standby", ...threadControl },
    fallbackOccurredAt: new Date("2026-11-30T00:00:00Z"),
  } as never)
const recorded = () => mocks.recordInboundDelivery.mock.calls[0]?.[0]

beforeEach(() => {
  vi.resetAllMocks()
  mocks.recordInboundDelivery.mockResolvedValue(null)
  mocks.readLiveness.mockResolvedValue("live")
})

describe("recordInboundThreadControl: unnamed standby owner wiring", () => {
  test("a WhatsApp inbox hands the service a resolver that asks Meta Business Agent for this inbox; nothing is asked here", async () => {
    await record("whatsapp")

    expect(mocks.readLiveness).not.toHaveBeenCalled()
    const resolver = recorded().resolveUnnamedStandbyOwner
    await expect(
      resolver({ workspaceId: "ws-1", inboxId: "inbox-1" }),
    ).resolves.toBe("ai_agent")
    expect(mocks.readLiveness).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      gateway,
    })
  })

  test.each([
    "notLive",
    "unknown",
  ] as const)("the agent %s: the resolver answers no owner (a partner BSP's thread is never claimed; an unreadable agent never fails the write)", async (liveness) => {
    mocks.readLiveness.mockResolvedValue(liveness)

    await record("whatsapp")

    await expect(
      recorded().resolveUnnamedStandbyOwner({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
      }),
    ).resolves.toBeNull()
  })

  test("a channel without a Meta Business Agent gets no resolver", async () => {
    await record("messenger")

    expect(recorded()).not.toHaveProperty("resolveUnnamedStandbyOwner")
  })

  test("an owner delivery gets no resolver", async () => {
    await record("whatsapp", { delivery: "owner" })

    expect(recorded()).not.toHaveProperty("resolveUnnamedStandbyOwner")
  })

  test("a role the delivery names is passed through", async () => {
    await record("whatsapp", { ownerRole: "escalation" })

    expect(recorded().ownerRole).toBe("escalation")
  })
})
