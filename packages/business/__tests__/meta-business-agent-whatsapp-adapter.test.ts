import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findIntegration: vi.fn(),
  findAutoTakeState: vi.fn(),
  suspendAutoTake: vi.fn(),
}))

vi.mock("../src/integration-whatsapp/service", () => ({
  integrationWhatsappService: {
    findByInboxIdForWorkspaceOrNull: mocks.findIntegration,
    findAutoTakeStateByInbox: mocks.findAutoTakeState,
    suspendAutoTakeByInbox: mocks.suspendAutoTake,
  },
}))

const { whatsappMetaBusinessAgentAdapter } = await import(
  "../src/meta-business-agent/adapters/whatsapp"
)

beforeEach(() => {
  vi.resetAllMocks()
})

describe("whatsappMetaBusinessAgentAdapter.resolveTarget", () => {
  test("is the number behind the inbox with its own token, looked up by workspace and inbox", async () => {
    mocks.findIntegration.mockResolvedValue({
      id: "iw-1",
      phoneNumberId: "phone-1",
      wabaId: "waba-1",
      businessId: "",
      auth: { tokens: { accessToken: "own-token" } },
    })

    await expect(
      whatsappMetaBusinessAgentAdapter.resolveTarget({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
      }),
    ).resolves.toEqual({
      channel: "whatsapp",
      inboxId: "inbox-1",
      integrationId: "iw-1",
      entityId: "phone-1",
      accessToken: "own-token",
      accountId: "waba-1",
      budgetOwner: null,
    })
    expect(mocks.findIntegration).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
    })
  })

  test("names the portfolio from the row's own business id when it is set", async () => {
    mocks.findIntegration.mockResolvedValue({
      id: "iw-1",
      phoneNumberId: "phone-1",
      wabaId: "waba-1",
      businessId: " 627 ",
      auth: { tokens: { accessToken: "own-token" } },
    })

    await expect(
      whatsappMetaBusinessAgentAdapter.resolveTarget({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
      }),
    ).resolves.toMatchObject({
      budgetOwner: {
        portfolioId: "627",
        portfolioName: null,
        accessToken: "own-token",
      },
    })
  })

  test("is null when the inbox has no WhatsApp number; there is no fallback token", async () => {
    mocks.findIntegration.mockResolvedValue(null)

    await expect(
      whatsappMetaBusinessAgentAdapter.resolveTarget({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
      }),
    ).resolves.toBeNull()
  })
})

describe("whatsappMetaBusinessAgentAdapter.resolveConsumerIdentities", () => {
  const resolve = (sourceId: string, sourceUserId: string | null) =>
    whatsappMetaBusinessAgentAdapter.resolveConsumerIdentities({
      sourceId,
      sourceUserId,
      sourceUsername: "@shop",
    })

  test("a phone-keyed contact has its E.164 phone, and a BSUID when it also has one", () => {
    expect(resolve("84901234567", null)).toEqual({
      phoneE164: "+84901234567",
      bsuid: null,
      igUsername: null,
    })
    expect(resolve("84901234567", "VN.abc")).toMatchObject({
      phoneE164: "+84901234567",
      bsuid: "VN.abc",
    })
  })

  test("a BSUID-keyed contact (source id equals its BSUID) has no phone", () => {
    expect(resolve("VN.abc", "VN.abc")).toEqual({
      phoneE164: null,
      bsuid: "VN.abc",
      igUsername: null,
    })
  })
})

describe("whatsappMetaBusinessAgentAdapter.readTakeCapability", () => {
  const ref = { workspaceId: "ws-1", inboxId: "inbox-1" }
  const checkedAt = "2026-12-01T10:00:00.000Z"

  test("may take only with routing on and the escalation role, and reports the grant and the suspension", async () => {
    const suspendedAt = new Date("2026-12-01T11:00:00.000Z")
    mocks.findAutoTakeState.mockResolvedValue({
      routingRoles: {
        enabled: true,
        roles: ["calls", "escalation"],
        isStandby: true,
        checkedAt,
        lastSyncFailedAt: "2026-12-01T10:30:00.000Z",
      },
      autoTakeSuspendedAt: suspendedAt,
    })
    await expect(
      whatsappMetaBusinessAgentAdapter.readTakeCapability(ref),
    ).resolves.toEqual({
      checkedAt: new Date(checkedAt),
      lastSyncFailedAt: new Date("2026-12-01T10:30:00.000Z"),
      canTake: true,
      heldRoles: ["calls", "escalation"],
      isStandbyGranted: true,
      suspendedAt,
    })
    expect(mocks.findAutoTakeState).toHaveBeenCalledWith(ref)
  })

  test.each([
    ["without the escalation role", { enabled: true, roles: ["calls"] }],
    ["with routing off", { enabled: false, roles: ["escalation"] }],
  ])("cannot take %s", async (_name, roles) => {
    mocks.findAutoTakeState.mockResolvedValue({
      routingRoles: { ...roles, isStandby: false, checkedAt },
      autoTakeSuspendedAt: null,
    })
    await expect(
      whatsappMetaBusinessAgentAdapter.readTakeCapability(ref),
    ).resolves.toMatchObject({ canTake: false, isStandbyGranted: false })
  })

  test("a number whose roles were never read reads as never checked, with no grant and no roles", async () => {
    mocks.findAutoTakeState.mockResolvedValue({
      routingRoles: null,
      autoTakeSuspendedAt: null,
    })
    await expect(
      whatsappMetaBusinessAgentAdapter.readTakeCapability(ref),
    ).resolves.toEqual({
      checkedAt: null,
      lastSyncFailedAt: null,
      canTake: false,
      heldRoles: [],
      isStandbyGranted: false,
      suspendedAt: null,
    })
  })

  test("an inbox with no connected number has no capability", async () => {
    mocks.findAutoTakeState.mockResolvedValue(null)
    await expect(
      whatsappMetaBusinessAgentAdapter.readTakeCapability(ref),
    ).resolves.toBeNull()
  })

  test("suspending goes to the number behind the inbox", async () => {
    const suspendedAt = new Date("2026-12-01T11:00:00.000Z")
    await whatsappMetaBusinessAgentAdapter.suspendAutoTake({
      ...ref,
      suspendedAt,
    })
    expect(mocks.suspendAutoTake).toHaveBeenCalledWith({ ...ref, suspendedAt })
  })
})
