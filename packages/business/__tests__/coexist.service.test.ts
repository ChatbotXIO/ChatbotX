import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  pickDueRuns: vi.fn(),
  createRun: vi.fn(),
  findLiveRun: vi.fn(),
  lockIntegration: vi.fn(),
  findOpenItemForInbox: vi.fn(),
  findIntegrationForCoexist: vi.fn(),
  setIntegrationCoexistEnabled: vi.fn(),
  tearDownActiveRunsForIntegration: vi.fn(),
  transaction: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    transaction: mocks.transaction,
  },
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  contactSyncRunRepository: {
    findOpenItemForInbox: mocks.findOpenItemForInbox,
  },
  coexistSyncRunRepository: {
    claimRunWithNewToken: vi.fn(),
    createRun: mocks.createRun,
    findIntegrationForCoexist: mocks.findIntegrationForCoexist,
    findLiveRun: mocks.findLiveRun,
    lockIntegration: mocks.lockIntegration,
    findResumeCeiling: vi.fn(),
    findRunById: vi.fn(),
    markFailed: vi.fn(),
    markMaxAttemptsFailed: vi.fn(),
    markPartial: vi.fn(),
    markSucceeded: vi.fn(),
    pickDueRuns: mocks.pickDueRuns,
    setIntegrationCoexistEnabled: mocks.setIntegrationCoexistEnabled,
    tearDownActiveRunsForIntegration: mocks.tearDownActiveRunsForIntegration,
    updateProgress: vi.fn(),
  },
}))

vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: {
    coexistInstagramSync: "coexistInstagramSync",
    coexistMessengerSync: "coexistMessengerSync",
    coexistWhatsappFlush: "coexistWhatsappFlush",
  },
}))

const { coexistJobStrategies, coexistService } = await import(
  "../src/coexist/service"
)

const tx = { tx: true }

describe("coexistService", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.transaction.mockImplementation(
      async (callback: (client: unknown) => Promise<unknown>) =>
        await callback(tx),
    )
    mocks.setIntegrationCoexistEnabled.mockResolvedValue({
      id: "integration-1",
      channel: "instagram",
    })
    mocks.findIntegrationForCoexist.mockResolvedValue({
      id: "integration-1",
      channel: "instagram",
      inboxId: "inbox-1",
    })
    mocks.createRun.mockResolvedValue({ id: "run-1" })
    mocks.findLiveRun.mockResolvedValue(null)
    mocks.lockIntegration.mockResolvedValue(undefined)
    mocks.findOpenItemForInbox.mockResolvedValue(null)
    mocks.tearDownActiveRunsForIntegration.mockResolvedValue(undefined)
  })

  test("enable flips the integration flag and creates an init run in one transaction", async () => {
    await expect(
      coexistService.enable({
        workspaceId: "workspace-1",
        integrationId: "integration-1",
        channel: "instagram",
      }),
    ).resolves.toEqual({ success: true, runId: "run-1" })

    expect(mocks.transaction).toHaveBeenCalledOnce()
    expect(mocks.findIntegrationForCoexist).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      integrationId: "integration-1",
      channel: "instagram",
      tx,
    })
    expect(mocks.setIntegrationCoexistEnabled).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      integrationId: "integration-1",
      channel: "instagram",
      enabled: true,
      tx,
    })
    expect(mocks.createRun).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      integrationId: "integration-1",
      channel: "instagram",
      triggerSource: "popup-enable",
      tx,
    })
  })

  test("enable locks the integration row before it looks at anything else", async () => {
    await coexistService.enable({
      workspaceId: "workspace-1",
      integrationId: "integration-1",
      channel: "instagram",
    })

    expect(mocks.lockIntegration).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      integrationId: "integration-1",
      channel: "instagram",
      tx,
    })
    expect(mocks.lockIntegration.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setIntegrationCoexistEnabled.mock.invocationCallOrder[0] ?? 0,
    )
  })

  test("enable is refused while the page's contacts import and a history sync is queued behind it", async () => {
    mocks.findOpenItemForInbox.mockResolvedValue({
      id: "item-1",
      followUpCoexist: true,
    })

    await expect(
      coexistService.enable({
        workspaceId: "workspace-1",
        integrationId: "integration-1",
        channel: "instagram",
      }),
    ).resolves.toEqual({ success: false, reason: "contact_import_running" })
    expect(mocks.findOpenItemForInbox).toHaveBeenCalledWith(
      { workspaceId: "workspace-1", inboxId: "inbox-1" },
      tx,
    )
    // Every guard runs before the switch: a refusal never leaves coexist on.
    expect(mocks.setIntegrationCoexistEnabled).not.toHaveBeenCalled()
    expect(mocks.createRun).not.toHaveBeenCalled()
  })

  test("an open menu-sync item (no history queued) does not refuse enable", async () => {
    mocks.findOpenItemForInbox.mockResolvedValue({
      id: "item-1",
      followUpCoexist: false,
    })

    await expect(
      coexistService.enable({
        workspaceId: "workspace-1",
        integrationId: "integration-1",
        channel: "instagram",
      }),
    ).resolves.toEqual({ success: true, runId: "run-1" })
  })

  test("enable joins a caller-owned transaction and never opens its own", async () => {
    const callerTx = { caller: true }

    await expect(
      coexistService.enable(
        {
          workspaceId: "workspace-1",
          integrationId: "integration-1",
          channel: "instagram",
          aiReadsSyncedHistory: true,
        },
        callerTx as never,
      ),
    ).resolves.toEqual({ success: true, runId: "run-1" })

    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.setIntegrationCoexistEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ aiReadsSyncedHistory: true, tx: callerTx }),
    )
    expect(mocks.createRun).toHaveBeenCalledWith(
      expect.objectContaining({ tx: callerTx }),
    )
  })

  test("enable returns not_found when the integration is invalid or not native Instagram", async () => {
    mocks.findIntegrationForCoexist.mockResolvedValueOnce(null)

    await expect(
      coexistService.enable({
        workspaceId: "workspace-1",
        integrationId: "integration-facebook-1",
        channel: "instagram",
      }),
    ).resolves.toEqual({ success: false, reason: "not_found" })

    expect(mocks.createRun).not.toHaveBeenCalled()
  })

  test("enable does not preflight quota for coexist channels", async () => {
    await expect(
      coexistService.enable({
        workspaceId: "workspace-1",
        integrationId: "integration-1",
        channel: "messenger",
      }),
    ).resolves.toEqual({ success: true, runId: "run-1" })

    expect(mocks.setIntegrationCoexistEnabled).toHaveBeenCalled()
    expect(mocks.createRun).toHaveBeenCalled()
  })

  // Re-confirming the popup while a WhatsApp run is parked in
  // `waiting` used to create a SECOND live run — the partial unique index only
  // dedups `init`. The buffer flush then picked the newest and the older run
  // lingered until the 24h timeout closed it `partial`/`history_timeout`.
  test("enable reuses a run already parked in `waiting` instead of creating a second", async () => {
    mocks.findIntegrationForCoexist.mockResolvedValue({
      id: "integration-1",
      channel: "whatsapp",
    })
    mocks.setIntegrationCoexistEnabled.mockResolvedValue({
      id: "integration-1",
      channel: "whatsapp",
    })
    mocks.findLiveRun.mockResolvedValue({
      id: "run-waiting",
      status: "waiting",
    })

    await expect(
      coexistService.enable({
        workspaceId: "workspace-1",
        integrationId: "integration-1",
        channel: "whatsapp",
      }),
    ).resolves.toEqual({ success: true, runId: "run-waiting" })

    expect(mocks.createRun).not.toHaveBeenCalled()
    // The flag flip still happens — re-enabling must be idempotent, not a no-op.
    expect(mocks.setIntegrationCoexistEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true }),
    )
    expect(mocks.findLiveRun).toHaveBeenCalledWith({
      integrationId: "integration-1",
      channel: "whatsapp",
      tx,
    })
  })

  test("enable reuses a run already `running`", async () => {
    mocks.findLiveRun.mockResolvedValue({
      id: "run-running",
      status: "running",
    })

    await expect(
      coexistService.enable({
        workspaceId: "workspace-1",
        integrationId: "integration-1",
        channel: "instagram",
      }),
    ).resolves.toEqual({ success: true, runId: "run-running" })

    expect(mocks.createRun).not.toHaveBeenCalled()
  })

  test("disable flips the flag off and tears down active runs", async () => {
    await expect(
      coexistService.disable({
        workspaceId: "workspace-1",
        integrationId: "integration-1",
        channel: "messenger",
      }),
    ).resolves.toEqual({ success: true })

    expect(mocks.setIntegrationCoexistEnabled).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      integrationId: "integration-1",
      channel: "messenger",
      enabled: false,
      tx,
    })
    expect(mocks.tearDownActiveRunsForIntegration).toHaveBeenCalledWith({
      channel: "messenger",
      integrationId: "integration-1",
      currentError: "Coexist disabled",
      tx,
    })
  })

  test("disable joins a caller-owned transaction and records the caller's reason", async () => {
    const callerTx = { caller: true }
    mocks.setIntegrationCoexistEnabled.mockResolvedValue({
      id: "integration-1",
    })

    await expect(
      coexistService.disable({
        workspaceId: "workspace-1",
        integrationId: "integration-1",
        channel: "whatsapp",
        currentError: "Provider removed access",
        tx: callerTx as never,
      }),
    ).resolves.toEqual({ success: true })

    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.setIntegrationCoexistEnabled).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      integrationId: "integration-1",
      channel: "whatsapp",
      enabled: false,
      tx: callerTx,
    })
    expect(mocks.tearDownActiveRunsForIntegration).toHaveBeenCalledWith({
      channel: "whatsapp",
      integrationId: "integration-1",
      currentError: "Provider removed access",
      tx: callerTx,
    })
  })

  test("strategy registry covers pull and buffered coexist channels", () => {
    expect(coexistJobStrategies).toEqual({
      messenger: { mode: "pull", action: "coexistMessengerSync" },
      instagram: { mode: "pull", action: "coexistInstagramSync" },
      whatsapp: { mode: "buffered", action: "coexistWhatsappFlush" },
      zaloPersonal: { mode: "listener" },
      tiktokPersonal: { mode: "listener" },
    })
  })

  test("the scheduler never picks listener-driven runs", async () => {
    mocks.pickDueRuns.mockResolvedValue([])
    await coexistService.pickDueRuns({
      type: "coexist",
      batchSize: 10,
      maxAttempts: 5,
    })
    expect(mocks.pickDueRuns).toHaveBeenCalledWith({
      type: "coexist",
      batchSize: 10,
      maxAttempts: 5,
      excludeChannels: ["zaloPersonal", "tiktokPersonal"],
    })
  })
})
