import { metaCapiStatusValues } from "@chatbotx.io/database/schema"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const tx = { marker: "tx" }
  return {
    tx,
    transaction: vi.fn(),
    finishSending: vi.fn(),
    updateCapiStatus: vi.fn(),
    resolveLinks: vi.fn(),
    recordTerminal: vi.fn(),
    markDirty: vi.fn(),
    lockDayShared: vi.fn(),
    listTimezones: vi.fn(),
    lockTimezoneShared: vi.fn(),
    touchLastSent: vi.fn(),
    warn: vi.fn(),
  }
})

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.transaction },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiEventRepository: { finishSending: mocks.finishSending },
  adsConversionEventRepository: { updateCapiStatus: mocks.updateCapiStatus },
  conversionEventRepository: {
    resolveLinks: mocks.resolveLinks,
    recordTerminal: mocks.recordTerminal,
  },
  conversionStatRepository: {
    markDirty: mocks.markDirty,
    lockDayShared: mocks.lockDayShared,
    lockTimezoneShared: mocks.lockTimezoneShared,
  },
  workspaceRepository: { listTimezones: mocks.listTimezones },
  metaCapiDestinationRepository: { touchLastSent: mocks.touchLastSent },
}))
vi.mock("../src/logger", () => ({ logger: { warn: mocks.warn } }))

const { metaCapiTerminalTransition } = await import(
  "../src/conversions/terminal-transition"
)
const { adsConversionTerminalTransition } = await import(
  "../src/conversions/terminal-transition"
)

const OCCURRED_AT = new Date("2026-12-02T23:30:00.000Z")
const terminalMetaStatuses = metaCapiStatusValues.filter(
  (status) => status !== "pending" && status !== "sending",
)

const metaRow = (capiStatus: string) => ({
  id: "77",
  workspaceId: "5",
  channel: "whatsapp",
  integrationId: "9",
  contactInboxId: "31",
  eventName: "LeadSubmitted",
  source: "flowStep",
  occurredAt: OCCURRED_AT,
  capiStatus,
  attempt: 0,
})

const adsRow = (capiStatus: string) => ({
  id: "88",
  workspaceId: "5",
  channel: "messenger",
  integrationMessengerId: "12",
  integrationWhatsappId: null,
  integrationInstagramId: null,
  contactInboxId: "31",
  source: "rule",
  eventType: "lead",
  occurredAt: OCCURRED_AT,
  capiStatus,
})

const metaInput = (to: string) => ({
  id: "77",
  workspaceId: "5",
  claimToken: "tok",
  to,
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.transaction.mockImplementation(
    async (run: (tx: unknown) => Promise<unknown>) => await run(mocks.tx),
  )
  mocks.listTimezones.mockResolvedValue([
    { id: "5", timezone: "Asia/Kathmandu" },
  ])
  mocks.resolveLinks.mockResolvedValue({ inboxId: "21", contactId: "40" })
})

describe("metaCapiTerminalTransition", () => {
  test.each(
    terminalMetaStatuses,
  )("%s writes the status, the history row and the day marker in one transaction", async (to) => {
    mocks.finishSending.mockResolvedValue(metaRow(to))

    const event = await metaCapiTerminalTransition(
      metaInput(to) as Parameters<typeof metaCapiTerminalTransition>[0],
    )

    expect(event).toMatchObject({ id: "77", capiStatus: to })
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.anything(),
      mocks.tx,
    )
    expect(mocks.recordTerminal).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "mc_77",
        destinationKey: "meta:whatsapp:21",
      }),
      mocks.tx,
    )
    // 23:30 UTC is already the next local day in Asia/Kathmandu (+05:45).
    const day = { workspaceId: "5", localDate: "2026-12-03" }
    expect(mocks.lockDayShared).toHaveBeenCalledWith(day, mocks.tx)
    expect(mocks.markDirty).toHaveBeenCalledWith([day], mocks.tx)
    // The shared lock is taken before the history row is written.
    expect(mocks.lockDayShared.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.recordTerminal.mock.invocationCallOrder[0] ?? 0,
    )
    // The zone is read inside the transaction, under the shared zone lock taken first.
    expect(mocks.lockTimezoneShared).toHaveBeenCalledWith(["5"], mocks.tx)
    expect(mocks.listTimezones).toHaveBeenCalledWith(["5"], mocks.tx)
    expect(mocks.lockTimezoneShared.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.listTimezones.mock.invocationCallOrder[0] ?? 0,
    )
    expect(mocks.listTimezones.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.finishSending.mock.invocationCallOrder[0] ?? 0,
    )
  })

  test.each(
    terminalMetaStatuses,
  )("%s: a failing history write rejects the whole transition", async (to) => {
    mocks.finishSending.mockResolvedValue(metaRow(to))
    mocks.recordTerminal.mockRejectedValue(new Error("history down"))

    await expect(
      metaCapiTerminalTransition(
        metaInput(to) as Parameters<typeof metaCapiTerminalTransition>[0],
      ),
    ).rejects.toThrow("history down")
    // The transaction callback threw, so the status update rolls back with it.
    expect(mocks.markDirty).not.toHaveBeenCalled()
  })

  test("a send that carried a test code is recorded as a test and the flag is not passed to the working-table update", async () => {
    mocks.finishSending.mockResolvedValue(metaRow("sent"))

    await metaCapiTerminalTransition({
      ...(metaInput("sent") as Parameters<
        typeof metaCapiTerminalTransition
      >[0]),
      carriedTestCode: true,
    })

    expect(mocks.recordTerminal).toHaveBeenCalledWith(
      expect.objectContaining({ isTest: true }),
      mocks.tx,
    )
    expect(mocks.finishSending.mock.calls[0]?.[0]).not.toHaveProperty(
      "carriedTestCode",
    )
  })

  test("a lost lease writes neither history nor a marker", async () => {
    mocks.finishSending.mockResolvedValue(null)

    await expect(
      metaCapiTerminalTransition(
        metaInput("sent") as Parameters<typeof metaCapiTerminalTransition>[0],
      ),
    ).resolves.toBeNull()

    expect(mocks.recordTerminal).not.toHaveBeenCalled()
    expect(mocks.markDirty).not.toHaveBeenCalled()
  })

  test.each([
    "pending",
    "sending",
  ])("rejects %s as a target without opening a transaction", async (to) => {
    await expect(
      metaCapiTerminalTransition(
        metaInput(to) as Parameters<typeof metaCapiTerminalTransition>[0],
      ),
    ).rejects.toThrow()
    expect(mocks.transaction).not.toHaveBeenCalled()
  })
})

describe("the destination's last sent", () => {
  const SENT_AT = new Date("2026-12-03T08:00:00.000Z")
  const adsSend = (to: "sent" | "failed") => ({
    id: "88",
    workspaceId: "5",
    from: "pending" as const,
    to,
  })

  test("a production Meta CAPI sent event advances it after the transaction committed", async () => {
    mocks.finishSending.mockResolvedValue({
      ...metaRow("sent"),
      capiSentAt: SENT_AT,
    })

    await metaCapiTerminalTransition(
      metaInput("sent") as Parameters<typeof metaCapiTerminalTransition>[0],
    )

    expect(mocks.touchLastSent).toHaveBeenCalledWith({
      workspaceId: "5",
      channel: "whatsapp",
      integrationId: "9",
      sentAt: SENT_AT,
    })
    // Not inside the transaction: no second argument carrying the transaction.
    expect(mocks.touchLastSent.mock.calls[0]).toHaveLength(1)
  })

  test("a production Auto send sent event advances the integration of its channel", async () => {
    mocks.updateCapiStatus.mockResolvedValue({
      ...adsRow("sent"),
      capiSentAt: SENT_AT,
    })

    await adsConversionTerminalTransition(adsSend("sent"))

    expect(mocks.touchLastSent).toHaveBeenCalledWith({
      workspaceId: "5",
      channel: "messenger",
      integrationId: "12",
      sentAt: SENT_AT,
    })
  })

  test.each(
    terminalMetaStatuses.filter((status) => status !== "sent"),
  )("a %s Meta CAPI event does not", async (to) => {
    mocks.finishSending.mockResolvedValue(metaRow(to))

    await metaCapiTerminalTransition(
      metaInput(to) as Parameters<typeof metaCapiTerminalTransition>[0],
    )

    expect(mocks.touchLastSent).not.toHaveBeenCalled()
  })

  test("a failed Auto send event does not", async () => {
    mocks.updateCapiStatus.mockResolvedValue(adsRow("failed"))

    await adsConversionTerminalTransition(adsSend("failed"))

    expect(mocks.touchLastSent).not.toHaveBeenCalled()
  })

  test("a test send (a test code, or a manual test) does not", async () => {
    mocks.finishSending.mockResolvedValue(metaRow("sent"))
    await metaCapiTerminalTransition({
      ...(metaInput("sent") as Parameters<
        typeof metaCapiTerminalTransition
      >[0]),
      carriedTestCode: true,
    })
    mocks.finishSending.mockResolvedValue({
      ...metaRow("sent"),
      source: "manualTest",
    })
    await metaCapiTerminalTransition(
      metaInput("sent") as Parameters<typeof metaCapiTerminalTransition>[0],
    )

    expect(mocks.touchLastSent).not.toHaveBeenCalled()
  })

  test("a lost lease does not", async () => {
    mocks.finishSending.mockResolvedValue(null)

    await metaCapiTerminalTransition(
      metaInput("sent") as Parameters<typeof metaCapiTerminalTransition>[0],
    )

    expect(mocks.touchLastSent).not.toHaveBeenCalled()
  })

  test("a failing update is logged and the delivery still succeeds", async () => {
    mocks.finishSending.mockResolvedValue(metaRow("sent"))
    mocks.touchLastSent.mockRejectedValue(new Error("integration row busy"))

    await expect(
      metaCapiTerminalTransition(
        metaInput("sent") as Parameters<typeof metaCapiTerminalTransition>[0],
      ),
    ).resolves.toMatchObject({ id: "77" })
    expect(mocks.warn).toHaveBeenCalledTimes(1)
  })
})

describe("adsConversionTerminalTransition", () => {
  const adsTargets = [
    "sent",
    "failed",
    "skipped_no_scope",
    "skipped_region",
  ] as const

  test.each(
    adsTargets,
  )("%s writes the status, the history row and the day marker in one transaction", async (to) => {
    mocks.updateCapiStatus.mockResolvedValue(adsRow(to))

    const event = await adsConversionTerminalTransition({
      id: "88",
      workspaceId: "5",
      from: "pending",
      to,
    })

    expect(event).toMatchObject({ id: "88", capiStatus: to })
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith(
      { id: "88", workspaceId: "5", from: "pending", to },
      mocks.tx,
    )
    expect(mocks.resolveLinks).toHaveBeenCalledWith(
      {
        workspaceId: "5",
        channel: "messenger",
        integrationId: "12",
        contactInboxId: "31",
      },
      mocks.tx,
    )
    expect(mocks.recordTerminal).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "ac_88",
        destinationKey: "meta:messenger:21",
      }),
      mocks.tx,
    )
    expect(mocks.markDirty).toHaveBeenCalledWith(
      [{ workspaceId: "5", localDate: "2026-12-03" }],
      mocks.tx,
    )
  })

  test.each(
    adsTargets,
  )("%s: a failing history write rejects the whole transition", async (to) => {
    mocks.updateCapiStatus.mockResolvedValue(adsRow(to))
    mocks.markDirty.mockRejectedValue(new Error("marker down"))

    await expect(
      adsConversionTerminalTransition({
        id: "88",
        workspaceId: "5",
        from: "pending",
        to,
      }),
    ).rejects.toThrow("marker down")
  })

  test("a failed compare-and-set writes no history", async () => {
    mocks.updateCapiStatus.mockResolvedValue(null)

    await expect(
      adsConversionTerminalTransition({
        id: "88",
        workspaceId: "5",
        from: "pending",
        to: "failed",
      }),
    ).resolves.toBeNull()

    expect(mocks.recordTerminal).not.toHaveBeenCalled()
    expect(mocks.markDirty).not.toHaveBeenCalled()
  })

  test("an event ends from `sending` only under its lease: the claim token fences the write and is required", async () => {
    mocks.updateCapiStatus.mockResolvedValue(adsRow("failed"))

    await adsConversionTerminalTransition({
      id: "88",
      workspaceId: "5",
      from: "sending",
      claimToken: "tok-1",
      to: "failed",
      capiError: "capi:outcomeUnknown",
    })

    expect(mocks.updateCapiStatus).toHaveBeenCalledWith(
      {
        id: "88",
        workspaceId: "5",
        from: "sending",
        claimToken: "tok-1",
        to: "failed",
        capiError: "capi:outcomeUnknown",
      },
      mocks.tx,
    )
    await expect(
      adsConversionTerminalTransition({
        id: "88",
        workspaceId: "5",
        from: "sending",
        to: "failed",
      } as never),
    ).rejects.toThrow()
  })

  test("the in-flight statuses are not terminal targets", async () => {
    for (const to of ["pending", "sending"]) {
      await expect(
        adsConversionTerminalTransition({
          id: "88",
          workspaceId: "5",
          from: "pending",
          to,
        } as never),
      ).rejects.toThrow()
    }
    expect(mocks.updateCapiStatus).not.toHaveBeenCalled()
  })
})
