// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  find: vi.fn(),
  findDetails: vi.fn(),
  listByInboxIds: vi.fn(),
  resolveLabels: vi.fn(),
}))

vi.mock("../src/import/service", () => ({
  importService: { list: mocks.list, find: mocks.find },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  importRepository: { findConversionEventDetails: mocks.findDetails },
  metaCapiDestinationRepository: { listByInboxIds: mocks.listByInboxIds },
  conversionEventRepository: { resolveLabels: mocks.resolveLabels },
}))

const {
  findConversionEventImport,
  getConversionImportView,
  listConversionEventImports,
  listConversionImportsView,
} = await import("../src/import/conversion-event-import-view")

const row = (overrides: Record<string, unknown> = {}) => ({
  id: "5",
  workspaceId: "ws-1",
  userId: null,
  fileId: "9",
  fileName: "sales.csv",
  type: "conversionEvents",
  status: "completed",
  totalCount: 10,
  processedCount: 10,
  successCount: 7,
  failedCount: 3,
  errorMessage: null,
  errorSample: [],
  completedAt: null,
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
  updatedAt: new Date("2026-12-01T00:00:00.000Z"),
  ...overrides,
})

const details = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  inboxId: "31",
  resultSummary: { countsByReason: { matched: 4, offline: 3, duplicate: 3 } },
  cancelRequestedAt: null,
  dryRun: false,
  startedVia: "member",
  startedByName: "Lan",
  ...overrides,
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findDetails.mockImplementation(async ({ ids }: { ids: string[] }) =>
    ids.map((id) => details(id)),
  )
  mocks.listByInboxIds.mockResolvedValue([
    { channel: "messenger", inboxId: "31", integrationId: "9" },
  ])
  mocks.resolveLabels.mockResolvedValue({
    destinations: { "messenger:31": "Shop A" },
  })
})

describe("conversion event import view", () => {
  test("names the destination and the counts by reason, and hides the inbox", async () => {
    mocks.find.mockResolvedValue(row())

    const view = await findConversionEventImport({
      workspaceId: "ws-1",
      id: "5",
    })

    expect(view).toMatchObject({
      destinationKey: "meta:messenger:31",
      countsByReason: { matched: 4, offline: 3, duplicate: 3 },
      cancelRequested: false,
      dryRun: false,
    })
    expect(mocks.listByInboxIds).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxIds: ["31"],
    })
    expect(mocks.find).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "5",
      type: "conversionEvents",
    })
  })

  test("names the destination (key, kind, name) in one keyed read, not by paging every destination", async () => {
    mocks.find.mockResolvedValue(row())

    const view = await findConversionEventImport({
      workspaceId: "ws-1",
      id: "5",
    })

    expect(view?.destination).toEqual({
      key: "meta:messenger:31",
      kind: "messengerPage",
      name: "Shop A",
    })
    expect(mocks.resolveLabels).toHaveBeenCalledTimes(1)
    expect(mocks.resolveLabels).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        inboxes: [{ channel: "messenger", inboxId: "31" }],
      }),
    )
  })

  test("a destination whose Page was deleted keeps its key and has no name", async () => {
    mocks.find.mockResolvedValue(row())
    mocks.resolveLabels.mockResolvedValue({ destinations: {} })

    const view = await findConversionEventImport({
      workspaceId: "ws-1",
      id: "5",
    })

    expect(view?.destination).toMatchObject({
      key: "meta:messenger:31",
      name: null,
    })
  })

  test("a failed import says why in a stable code; any other has none", async () => {
    mocks.find.mockResolvedValue(row({ status: "failed" }))
    mocks.findDetails.mockResolvedValue([
      details("5", { resultSummary: { failureCode: "destinationGone" } }),
    ])
    expect(
      (await findConversionEventImport({ workspaceId: "ws-1", id: "5" }))
        ?.failureCode,
    ).toBe("destinationGone")

    mocks.find.mockResolvedValue(row())
    mocks.findDetails.mockResolvedValue([details("5")])
    expect(
      (await findConversionEventImport({ workspaceId: "ws-1", id: "5" }))
        ?.failureCode,
    ).toBeNull()
  })

  test.each([
    [
      "a member is named",
      { startedVia: "member", startedByName: "Lan" },
      { kind: "member", name: "Lan" },
    ],
    [
      "an API-token start reads `api`",
      { startedVia: "api", startedByName: null },
      { kind: "api" },
    ],
    [
      "an import that predates the marker has no known starter, not `api`",
      { startedVia: undefined, startedByName: null },
      null,
    ],
    [
      "a member who was deleted has no known starter, not `api`",
      { startedVia: "member", startedByName: null },
      null,
    ],
  ])("who started it: %s", async (_name, overrides, expected) => {
    mocks.find.mockResolvedValue(row())
    mocks.findDetails.mockResolvedValue([details("5", overrides)])

    const view = await findConversionEventImport({
      workspaceId: "ws-1",
      id: "5",
    })

    expect(view?.startedBy).toEqual(expected)
  })

  test("an import of another workspace is null", async () => {
    mocks.find.mockResolvedValue(undefined)

    await expect(
      findConversionEventImport({ workspaceId: "ws-1", id: "5" }),
    ).resolves.toBeNull()
    expect(mocks.findDetails).not.toHaveBeenCalled()
  })

  test("a destination that is gone has no key, and an unfinished import has no counts yet", async () => {
    mocks.find.mockResolvedValue(row())
    mocks.findDetails.mockResolvedValue([
      details("5", {
        inboxId: "99",
        resultSummary: {},
        cancelRequestedAt: new Date(),
        dryRun: true,
      }),
    ])

    await expect(
      findConversionEventImport({ workspaceId: "ws-1", id: "5" }),
    ).resolves.toMatchObject({
      destinationKey: null,
      countsByReason: {},
      cancelRequested: true,
      dryRun: true,
    })
  })

  test("a page of imports reads the details and the destinations once, keyed by the page", async () => {
    mocks.list.mockResolvedValue({
      data: [row({ id: "5" }), row({ id: "6" }), row({ id: "7" })],
      pageCount: 1,
    })

    const page = await listConversionEventImports({
      workspaceId: "ws-1",
      status: "completed",
    })

    expect(page.data.map((item) => item.destinationKey)).toEqual([
      "meta:messenger:31",
      "meta:messenger:31",
      "meta:messenger:31",
    ])
    expect(page.pageCount).toBe(1)
    expect(mocks.findDetails).toHaveBeenCalledTimes(1)
    expect(mocks.listByInboxIds).toHaveBeenCalledTimes(1)
    expect(mocks.listByInboxIds).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxIds: ["31"],
    })
    expect(mocks.list).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      status: "completed",
      type: "conversionEvents",
    })
  })
})

describe("the views the routes and pages return", () => {
  test("every listed import is tagged as a conversion import", async () => {
    mocks.list.mockResolvedValue({ data: [row({ id: "5" })], pageCount: 1 })

    const page = await listConversionImportsView({ workspaceId: "ws-1" })

    expect(page.data.map((item) => item.type)).toEqual(["conversionEvents"])
    expect(page.pageCount).toBe(1)
  })

  test("one import is tagged, and one that is not the workspace's is a not-found", async () => {
    mocks.find.mockResolvedValueOnce(row())
    expect(
      await getConversionImportView({ workspaceId: "ws-1", id: "5" }),
    ).toMatchObject({ id: "5", type: "conversionEvents" })

    mocks.find.mockResolvedValueOnce(null)
    await expect(
      getConversionImportView({ workspaceId: "ws-1", id: "6" }),
    ).rejects.toThrow("Import not found")
  })
})
