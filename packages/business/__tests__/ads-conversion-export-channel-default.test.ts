import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listExportSegmentRows: vi.fn(),
  listAdsExportRows: vi.fn(),
  findInboxIds: vi.fn(),
  findBackfillState: vi.fn(),
  listPendingExportRows: vi.fn(),
  listContactsBySegment: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  adsConversionEventRepository: {
    listExportSegmentRows: mocks.listExportSegmentRows,
    listPendingExportRows: mocks.listPendingExportRows,
  },
  contactConversionRepository: {
    listContactsBySegment: mocks.listContactsBySegment,
  },
  conversionEventRepository: {
    findBackfillState: mocks.findBackfillState,
    listAdsExportRows: mocks.listAdsExportRows,
    findInboxIds: mocks.findInboxIds,
  },
  adsConversionRuleRepository: {},
  integrationFacebookAdsRepository: {},
  integrationWhatsappRepository: {},
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: { sendConversionEvent: "sendConversionEvent" },
  enqueueIntegrationJob: vi.fn(),
}))

const { adsConversionService } = await import("../src/ads-conversion/service")
const { resetHistoryReadiness } = await import(
  "../src/conversions/history-readiness"
)

const baseInput = {
  workspaceId: "1",
  segment: "leads" as const,
  since: new Date("2026-08-10T00:00:00.000Z"),
  until: new Date("2026-08-11T23:59:59.999Z"),
  limit: 500,
}

beforeEach(() => {
  vi.clearAllMocks()
  resetHistoryReadiness()
  mocks.findBackfillState.mockResolvedValue({ doneAt: new Date() })
  mocks.listPendingExportRows.mockResolvedValue([])
  mocks.listContactsBySegment.mockResolvedValue({ rows: [], hasMore: false })
  mocks.listExportSegmentRows.mockResolvedValue({ rows: [], hasMore: false })
  mocks.listAdsExportRows.mockResolvedValue({ rows: [], hasMore: false })
  mocks.findInboxIds.mockResolvedValue(new Map([["333", "7"]]))
})

describe("AdsConversionService.listExportRows channel default", () => {
  test("defaults to whatsapp when channel and every integration id are absent", async () => {
    await adsConversionService.listExportRows(baseInput)

    expect(mocks.listAdsExportRows).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "whatsapp", event: "lead" }),
      undefined,
    )
  })

  test.each([
    ["messenger", { integrationMessengerId: "333" }, "meta:messenger:7"],
    ["instagram", { integrationInstagramId: "333" }, "meta:instagram:7"],
    ["whatsapp", { integrationWhatsappId: "333" }, "meta:whatsapp:7"],
  ])("leaves channel undefined and narrows to the destination when a %s integration id is present", async (_channel, ids, key) => {
    await adsConversionService.listExportRows({ ...baseInput, ...ids })

    expect(mocks.listAdsExportRows).toHaveBeenCalledWith(
      expect.objectContaining({ channel: undefined, destinationKeys: [key] }),
      undefined,
    )
  })

  test("never overrides an explicit channel", async () => {
    await adsConversionService.listExportRows({
      ...baseInput,
      channel: "messenger",
    })

    expect(mocks.listAdsExportRows).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "messenger" }),
      undefined,
    )
  })

  test("reads leads and purchases from the working table until the history backfill is done", async () => {
    mocks.findBackfillState.mockResolvedValue(null)

    await adsConversionService.listExportRows(baseInput)

    expect(mocks.listExportSegmentRows).toHaveBeenCalledTimes(1)
    expect(mocks.listAdsExportRows).not.toHaveBeenCalled()
  })

  test("reads the conversations segment from the contact inboxes, not from history", async () => {
    await adsConversionService.listExportRows({
      ...baseInput,
      segment: "conversations",
    })

    expect(mocks.listExportSegmentRows).toHaveBeenCalledTimes(1)
    expect(mocks.listAdsExportRows).not.toHaveBeenCalled()
  })
})

describe("AdsConversionService.listAllChannelExportRows", () => {
  test("applies no channel filter and asks for each row's channel", async () => {
    await adsConversionService.listAllChannelExportRows({
      workspaceId: "1",
      segment: "purchases",
      since: baseInput.since,
      until: baseInput.until,
      limit: 500,
    })

    expect(mocks.listAdsExportRows).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: undefined,
        event: "purchase",
      }),
      undefined,
    )
  })
})

describe("AdsConversionService.listRetargetContacts", () => {
  const input = {
    workspaceId: "1",
    segment: "leads" as const,
    since: new Date("2026-08-10T00:00:00.000Z"),
    until: new Date("2026-08-11T23:59:59.999Z"),
    limit: 500,
  }

  test("reads the per-contact summary, never defaults the channel (any-channel saved filter semantics) and has no age limit", async () => {
    await adsConversionService.listRetargetContacts({
      ...input,
      since: new Date("2000-01-01T00:00:00.000Z"),
      source: await adsConversionService.resolveRetargetSource(),
    })

    expect(mocks.listContactsBySegment).toHaveBeenCalledTimes(1)
    expect(
      mocks.listContactsBySegment.mock.calls[0]?.[0].channel,
    ).toBeUndefined()
    expect(mocks.listAdsExportRows).not.toHaveBeenCalled()
  })

  test("a run that chose the working table keeps it even once the backfill is done: the sources page by different cursors", async () => {
    await adsConversionService.listRetargetContacts({
      ...input,
      source: "workingTable",
    })

    expect(mocks.listExportSegmentRows).toHaveBeenCalledTimes(1)
    expect(mocks.listContactsBySegment).not.toHaveBeenCalled()
  })

  test("resolves the source from the backfill state", async () => {
    await expect(adsConversionService.resolveRetargetSource()).resolves.toBe(
      "summary",
    )
  })

  test("reads the working table until the history backfill is done", async () => {
    mocks.findBackfillState.mockResolvedValue(null)

    await adsConversionService.listRetargetContacts({
      ...input,
      source: await adsConversionService.resolveRetargetSource(),
    })

    expect(mocks.listExportSegmentRows).toHaveBeenCalledTimes(1)
    expect(mocks.listContactsBySegment).not.toHaveBeenCalled()
  })
})
