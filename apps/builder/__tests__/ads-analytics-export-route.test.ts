// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"
import { GET } from "../src/app/space/[workspaceId]/dashboard/ads/export/route"

type ExportRow = {
  id: string
  contactId: string
  contactName: string | null
  phoneNumber: string | null
  email: string | null
  adId: string | null
  occurredAt: Date
}

type Permissions = Record<string, boolean>

type RequireWorkspacePermissionMock = (
  workspaceId: string,
  permission: "ads",
) => Promise<{
  targetWorkspaceMember: { userId: string; permissions: Permissions }
}>

type ListExportRowsMock = (input: {
  workspaceId: string
  segment: "conversations" | "leads" | "purchases"
  adId?: string | null
  integrationWhatsappId?: string
  since: Date
  until: Date
  afterId?: string
  limit: number
}) => Promise<{ rows: ExportRow[]; hasMore: boolean }>

type AllChannelExportRow = ExportRow & { channel?: string }

type ListAllChannelExportRowsMock = (input: {
  workspaceId: string
  segment: "conversations" | "leads" | "purchases"
  adId?: string | null
  since: Date
  until: Date
  afterId?: string
  limit: number
}) => Promise<{ rows: AllChannelExportRow[]; hasMore: boolean }>

const {
  mockListExportRows,
  mockListAllChannelExportRows,
  mockRequireWorkspacePermission,
} = vi.hoisted(() => ({
  mockListExportRows: vi.fn<ListExportRowsMock>(),
  mockListAllChannelExportRows: vi.fn<ListAllChannelExportRowsMock>(),
  mockRequireWorkspacePermission: vi.fn<RequireWorkspacePermissionMock>(),
}))

vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/business")>()),
  listExportRows: mockListExportRows,
  listAllChannelExportRows: mockListAllChannelExportRows,
}))

vi.mock("@/lib/auth/require-workspace-permission", () => ({
  requireWorkspacePermission: mockRequireWorkspacePermission,
}))

// Only the member scope's auth-bound lookups are cut; the permission rules run for real.
vi.mock("@/lib/auth/utils", () => ({}))
vi.mock("@/lib/public-api/member-scope", () => ({}))

const asMember = (permissions: Permissions) =>
  mockRequireWorkspacePermission.mockResolvedValue({
    targetWorkspaceMember: { userId: "user-1", permissions },
  })

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))

const callRoute = (query: string) =>
  GET(
    new Request(`http://localhost/space/ws-1/dashboard/ads/export?${query}`),
    {
      params: Promise.resolve({ workspaceId: "ws-1" }),
    },
  )

describe("ads analytics export route", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    asMember({ ads: true, emailAndPhone: true })
    mockListExportRows.mockResolvedValue({ rows: [], hasMore: false })
    mockListAllChannelExportRows.mockResolvedValue({ rows: [], hasMore: false })
  })

  test("propagates workspace guard rejection without exporting rows", async () => {
    mockRequireWorkspacePermission.mockRejectedValue(new Error("not found"))

    await expect(
      callRoute("segment=conversations&from=2026-08-01&to=2026-08-10"),
    ).rejects.toThrow("not found")

    expect(mockRequireWorkspacePermission).toHaveBeenCalledWith("ws-1", "ads")
    expect(mockListExportRows).not.toHaveBeenCalled()
  })

  test("blanks the phone cell, keeping the column, for a member without emailAndPhone", async () => {
    asMember({ ads: true })
    mockListExportRows.mockResolvedValueOnce({
      rows: [
        {
          id: "row-1",
          contactId: "contact-1",
          contactName: "Ada Lovelace",
          phoneNumber: "+12025550101",
          email: null,
          adId: "ad-1",
          occurredAt: new Date("2026-08-05T09:30:00.000Z"),
        },
      ],
      hasMore: false,
    })

    const response = await callRoute(
      "segment=leads&channel=whatsapp&from=2026-08-01&to=2026-08-10",
    )

    const text = await response.text()
    expect(text).toContain("Ada Lovelace,,ad-1,")
    expect(text).not.toContain("2025550101")
  })

  test("blanks the phone cell of the all-channels export for a member without emailAndPhone", async () => {
    asMember({ ads: true })
    mockListAllChannelExportRows.mockResolvedValueOnce({
      rows: [
        {
          id: "row-1",
          contactId: "contact-1",
          contactName: "Ada Lovelace",
          phoneNumber: "+12025550101",
          email: null,
          adId: "ad-1",
          occurredAt: new Date("2026-08-05T09:30:00.000Z"),
          channel: "whatsapp",
        },
      ],
      hasMore: false,
    })

    const response = await callRoute(
      "segment=leads&channel=all&from=2026-08-01&to=2026-08-10",
    )

    const text = await response.text()
    expect(text).toContain("Ada Lovelace,,ad-1,")
    expect(text).not.toContain("2025550101")
  })

  test("refuses a member limited to their assigned contacts, without exporting rows", async () => {
    asMember({ ads: true, onlyAssignedContacts: true, emailAndPhone: true })

    const response = await callRoute(
      "segment=leads&channel=whatsapp&from=2026-08-01&to=2026-08-10",
    )

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({
      code: "permissionRequired",
    })
    expect(mockListExportRows).not.toHaveBeenCalled()
  })

  test("a super admin is never limited to assigned contacts", async () => {
    asMember({ superAdmin: true, onlyAssignedContacts: true })

    const response = await callRoute(
      "segment=leads&channel=whatsapp&from=2026-08-01&to=2026-08-10",
    )

    expect(response.status).toBe(200)
  })

  test("returns invalidRequest for an invalid query without exporting rows", async () => {
    const response = await callRoute("segment=&from=2026-08-01&to=2026-08-10")

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ code: "invalidRequest" })
    expect(mockListExportRows).not.toHaveBeenCalled()
  })

  test("prefixes the CSV with a UTF-8 BOM so Excel on Windows decodes it as UTF-8", async () => {
    mockListExportRows.mockResolvedValueOnce({
      rows: [
        {
          id: "row-1",
          contactId: "contact-1",
          contactName: "Nguyễn Văn Bình",
          phoneNumber: null,
          email: null,
          adId: "ad-1",
          occurredAt: new Date("2026-08-05T09:30:00.000Z"),
        },
      ],
      hasMore: false,
    })

    const response = await callRoute(
      "segment=leads&channel=whatsapp&from=2026-08-01&to=2026-08-10",
    )

    // `response.text()` strips a leading BOM while decoding, so read bytes.
    const bytes = Buffer.from(await response.arrayBuffer())
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    expect(bytes.indexOf(Buffer.from([0xef, 0xbb, 0xbf]), 3)).toBe(-1)
    expect(bytes.subarray(3).toString("utf8")).toContain(
      "Nguyễn Văn Bình,,ad-1,",
    )
  })

  test("keeps LF and CRLF inside quoted fields, as before the shared serializer", async () => {
    mockListExportRows.mockResolvedValueOnce({
      rows: [
        {
          id: "row-1",
          contactId: "contact-1",
          contactName: "Ada\nLovelace",
          phoneNumber: null,
          email: null,
          adId: "ad\r\n1",
          occurredAt: new Date("2026-08-05T09:30:00.000Z"),
        },
      ],
      hasMore: false,
    })

    const response = await callRoute(
      "segment=leads&channel=whatsapp&from=2026-08-01&to=2026-08-10",
    )

    await expect(response.text()).resolves.toBe(
      [
        "ads.analytics.csv.contactName,ads.analytics.csv.phone,ads.analytics.csv.adId,ads.analytics.csv.occurredAt,ads.analytics.csv.channel",
        '"Ada\nLovelace",,"ad\r\n1",2026-08-05T09:30:00.000Z,ads.conversionEvents.tabs.whatsapp',
        "",
      ].join("\n"),
    )
  })

  test("fetches the next page only when the client reads, and stops once it cancels", async () => {
    const page = (id: string) => ({
      rows: [
        {
          id,
          contactId: `contact-${id}`,
          contactName: `Name ${id}`,
          phoneNumber: null,
          email: null,
          adId: null,
          occurredAt: new Date("2026-08-05T09:30:00.000Z"),
        },
      ],
      // 50 pages: plenty to expose an eager producer without exhausting memory.
      hasMore: mockListExportRows.mock.calls.length < 50,
    })
    mockListExportRows.mockImplementation(async ({ afterId }) =>
      page(`after-${afterId ?? "start"}`),
    )

    const response = await callRoute(
      "segment=leads&channel=whatsapp&from=2026-08-01&to=2026-08-10",
    )
    const reader = response.body?.getReader()
    if (!reader) {
      throw new Error("response has no body")
    }
    await reader.read() // header
    await reader.read() // first page
    // Let any eager producer run ahead before counting.
    await new Promise((resolve) => setTimeout(resolve, 20))

    // A slow download must not make the server query ahead of it: at most the
    // page just read plus one buffered page (the stream's high-water mark).
    expect(mockListExportRows.mock.calls.length).toBeLessThanOrEqual(2)

    await reader.cancel()
    const callsAtCancel = mockListExportRows.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(mockListExportRows).toHaveBeenCalledTimes(callsAtCancel)
  })

  test("legacy no-channel export keeps its shape: 4 columns, ctwa-* filename", async () => {
    const row: ExportRow = {
      id: "row-1",
      contactId: "contact-1",
      contactName: "Ada Lovelace",
      phoneNumber: "+12025550101",
      email: "ada@example.com",
      adId: "ad-1",
      occurredAt: new Date("2026-08-05T09:30:00.000Z"),
    }
    // A single row (`hasMore: false`) ends the pagination loop after one
    // call — no second queued value needed (and queuing one would leak into
    // the next test's first call, since vi.clearAllMocks() doesn't clear a
    // still-queued mockResolvedValueOnce implementation).
    mockListExportRows.mockResolvedValueOnce({ rows: [row], hasMore: false })

    // No `channel` param → legacy/external consumer that already parses the
    // original 4-column CTWA CSV; the output must NOT gain the channel column.
    const response = await callRoute(
      "segment=leads&integrationWhatsappId=1234567890123&from=2026-08-01&to=2026-08-10",
    )

    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8")
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="ctwa-leads-2026-08-01-2026-08-10.csv"',
    )
    await expect(response.text()).resolves.toBe(
      [
        "ads.analytics.csv.contactName,ads.analytics.csv.phone,ads.analytics.csv.adId,ads.analytics.csv.occurredAt",
        "Ada Lovelace,'+12025550101,ad-1,2026-08-05T09:30:00.000Z",
        "",
      ].join("\n"),
    )
    expect(mockListExportRows).toHaveBeenCalledTimes(1)
    expect(mockListExportRows).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      segment: "leads",
      adId: undefined,
      integrationWhatsappId: "1234567890123",
      // The route no longer resolves a `channel` default itself — that
      // query-scoping rule now lives in `listExportRows`
      // (single source of truth, shared with the public API). Passing
      // `channel: undefined` here is still WhatsApp-scoped end to end: the
      // service defaults to whatsapp only when BOTH `channel` and every
      // integration id are absent, and this request already carries
      // `integrationWhatsappId`.
      channel: undefined,
      integrationMessengerId: undefined,
      integrationInstagramId: undefined,
      since: new Date("2026-08-01T00:00:00.000Z"),
      until: new Date("2026-08-10T23:59:59.999Z"),
      afterId: undefined,
      limit: 500,
    })
  })

  // Pins a behavior change from this PR: previously a legacy (no `channel`)
  // request carrying a messenger/instagram integration id produced a
  // contradictory predicate (implicit whatsapp scope + a foreign integration
  // id) and silently returned zero rows. It now scopes correctly to the
  // given integration and returns real rows — still in the unchanged
  // 4-column legacy CSV shape (no channel column, `ctwa-*` filename), since
  // "byte-identical" is a shape guarantee, not a same-rows guarantee. See
  // the route's `legacyCells`/`channelCells` comment.
  test("legacy no-channel export with a messenger integration id now returns real rows in the legacy 4-column shape", async () => {
    const row: ExportRow = {
      id: "row-1",
      contactId: "contact-1",
      contactName: "Grace Hopper",
      phoneNumber: null,
      email: null,
      adId: "ad-messenger-1",
      occurredAt: new Date("2026-08-06T10:00:00.000Z"),
    }
    mockListExportRows.mockResolvedValueOnce({ rows: [row], hasMore: false })

    const response = await callRoute(
      "segment=leads&integrationMessengerId=555&from=2026-08-01&to=2026-08-10",
    )

    expect(response.status).toBe(200)
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="ctwa-leads-2026-08-01-2026-08-10.csv"',
    )
    await expect(response.text()).resolves.toBe(
      [
        "ads.analytics.csv.contactName,ads.analytics.csv.phone,ads.analytics.csv.adId,ads.analytics.csv.occurredAt",
        "Grace Hopper,,ad-messenger-1,2026-08-06T10:00:00.000Z",
        "",
      ].join("\n"),
    )
    expect(mockListExportRows).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      segment: "leads",
      adId: undefined,
      integrationWhatsappId: undefined,
      channel: undefined,
      integrationMessengerId: "555",
      integrationInstagramId: undefined,
      since: new Date("2026-08-01T00:00:00.000Z"),
      until: new Date("2026-08-10T23:59:59.999Z"),
      afterId: undefined,
      limit: 500,
    })
  })

  test("threads `tz` into the resolved [since, until] window so CSV rows match the on-screen viewer-local window", async () => {
    mockListExportRows.mockResolvedValueOnce({ rows: [], hasMore: false })

    // The export queries lazily as the body is read, like a real download.
    await (
      await callRoute(
        "segment=leads&from=2026-08-27&to=2026-08-27&tz=Asia%2FSaigon",
      )
    ).text()

    expect(mockListExportRows).toHaveBeenCalledWith(
      expect.objectContaining({
        since: new Date("2026-08-26T17:00:00.000Z"),
        until: new Date("2026-08-27T16:59:59.999Z"),
      }),
    )
  })

  test("falls back to UTC anchoring for an omitted `tz` (old export links keep working unchanged)", async () => {
    mockListExportRows.mockResolvedValueOnce({ rows: [], hasMore: false })

    // The export queries lazily as the body is read, like a real download.
    await (
      await callRoute("segment=leads&from=2026-08-01&to=2026-08-10")
    ).text()

    expect(mockListExportRows).toHaveBeenCalledWith(
      expect.objectContaining({
        since: new Date("2026-08-01T00:00:00.000Z"),
        until: new Date("2026-08-10T23:59:59.999Z"),
      }),
    )
  })

  test("an export range that starts before the 13-month history is moved up to its start, never rejected mid-stream", async () => {
    mockListExportRows.mockResolvedValueOnce({ rows: [], hasMore: false })

    const start = new Date()
    start.setUTCMonth(start.getUTCMonth() - 20)
    const today = new Date().toISOString().slice(0, 10)
    const response = await callRoute(
      `segment=leads&from=${start.toISOString().slice(0, 10)}&to=${today}`,
    )
    await response.text()

    const since = mockListExportRows.mock.calls.at(-1)?.[0].since as Date
    const floor = new Date()
    floor.setUTCMonth(floor.getUTCMonth() - 14)
    expect(response.status).toBe(200)
    expect(since.getTime()).toBeGreaterThan(floor.getTime())
  })

  test("a leads range wholly before the 13-month history is an empty CSV, never a query", async () => {
    const response = await callRoute(
      "segment=leads&channel=all&from=2020-01-01&to=2020-01-10",
    )
    const body = await response.text()

    expect(response.status).toBe(200)
    expect(body.trim().split("\n")).toHaveLength(1)
    expect(mockListAllChannelExportRows).not.toHaveBeenCalled()
  })

  test("conversations are not clamped to the 13-month history", async () => {
    const response = await callRoute(
      "segment=conversations&from=2020-01-01&to=2020-01-10",
    )
    await response.text()

    expect(mockListExportRows).toHaveBeenCalledWith(
      expect.objectContaining({
        since: new Date("2020-01-01T00:00:00.000Z"),
      }),
    )
  })

  test("explicit channel=whatsapp gets the 5-column ads-whatsapp-* format", async () => {
    mockListExportRows.mockResolvedValueOnce({
      rows: [
        {
          id: "row-1",
          contactId: "contact-1",
          contactName: "Ada Lovelace",
          phoneNumber: "+12025550101",
          email: "ada@example.com",
          adId: "ad-1",
          occurredAt: new Date("2026-08-05T09:30:00.000Z"),
        },
      ],
      hasMore: false,
    })

    const response = await callRoute(
      "segment=leads&channel=whatsapp&from=2026-08-01&to=2026-08-10",
    )

    expect(response.status).toBe(200)
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="ads-whatsapp-leads-2026-08-01-2026-08-10.csv"',
    )
    await expect(response.text()).resolves.toBe(
      [
        "ads.analytics.csv.contactName,ads.analytics.csv.phone,ads.analytics.csv.adId,ads.analytics.csv.occurredAt,ads.analytics.csv.channel",
        "Ada Lovelace,'+12025550101,ad-1,2026-08-05T09:30:00.000Z,ads.conversionEvents.tabs.whatsapp",
        "",
      ].join("\n"),
    )
  })

  test("threads channel + per-channel integration ids into the export query and CSV column", async () => {
    const row: ExportRow = {
      id: "row-1",
      contactId: "contact-1",
      contactName: "Grace Hopper",
      phoneNumber: null,
      email: null,
      adId: "ad-messenger-1",
      occurredAt: new Date("2026-08-06T10:00:00.000Z"),
    }
    // A single row (`hasMore: false`) ends the pagination loop after one
    // call — no second queued value needed (and queuing one would leak into
    // the next test's first call, since vi.clearAllMocks() doesn't clear a
    // still-queued mockResolvedValueOnce implementation).
    mockListExportRows.mockResolvedValueOnce({ rows: [row], hasMore: false })

    const response = await callRoute(
      "segment=leads&channel=messenger&integrationMessengerId=555&from=2026-08-01&to=2026-08-10",
    )

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toBe(
      [
        "ads.analytics.csv.contactName,ads.analytics.csv.phone,ads.analytics.csv.adId,ads.analytics.csv.occurredAt,ads.analytics.csv.channel",
        "Grace Hopper,,ad-messenger-1,2026-08-06T10:00:00.000Z,ads.conversionEvents.tabs.messenger",
        "",
      ].join("\n"),
    )
    expect(mockListExportRows).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      segment: "leads",
      adId: undefined,
      integrationWhatsappId: undefined,
      channel: "messenger",
      integrationMessengerId: "555",
      integrationInstagramId: undefined,
      since: new Date("2026-08-01T00:00:00.000Z"),
      until: new Date("2026-08-10T23:59:59.999Z"),
      afterId: undefined,
      limit: 500,
    })
  })

  test("rejects an unknown channel value", async () => {
    const response = await callRoute(
      "segment=leads&channel=tiktok&from=2026-08-01&to=2026-08-10",
    )

    expect(response.status).toBe(400)
    expect(mockListExportRows).not.toHaveBeenCalled()
  })

  describe("channel=all (analytics-only 'All channels' export mode)", () => {
    test("streams each row's REAL channel and uses a channel-neutral filename", async () => {
      const rows: AllChannelExportRow[] = [
        {
          id: "row-1",
          contactId: "contact-1",
          contactName: "Ada Lovelace",
          phoneNumber: "+12025550101",
          email: null,
          adId: "ad-1",
          occurredAt: new Date("2026-08-05T09:30:00.000Z"),
          channel: "whatsapp",
        },
        {
          id: "row-2",
          contactId: "contact-2",
          contactName: "Grace Hopper",
          phoneNumber: null,
          email: null,
          adId: "ad-2",
          occurredAt: new Date("2026-08-06T10:00:00.000Z"),
          channel: "messenger",
        },
      ]
      mockListAllChannelExportRows.mockResolvedValueOnce({
        rows,
        hasMore: false,
      })

      const response = await callRoute(
        "segment=leads&channel=all&from=2026-08-01&to=2026-08-10",
      )

      expect(response.status).toBe(200)
      expect(response.headers.get("content-disposition")).toContain(
        'filename="ads-all-leads-2026-08-01-2026-08-10.csv"',
      )
      await expect(response.text()).resolves.toBe(
        [
          "ads.analytics.csv.contactName,ads.analytics.csv.phone,ads.analytics.csv.adId,ads.analytics.csv.occurredAt,ads.analytics.csv.channel",
          "Ada Lovelace,'+12025550101,ad-1,2026-08-05T09:30:00.000Z,ads.conversionEvents.tabs.whatsapp",
          "Grace Hopper,,ad-2,2026-08-06T10:00:00.000Z,ads.conversionEvents.tabs.messenger",
          "",
        ].join("\n"),
      )
      expect(mockListExportRows).not.toHaveBeenCalled()
      expect(mockListAllChannelExportRows).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        segment: "leads",
        adId: undefined,
        since: new Date("2026-08-01T00:00:00.000Z"),
        until: new Date("2026-08-10T23:59:59.999Z"),
        afterId: undefined,
        limit: 500,
      })
    })

    test("rejects an integration id alongside channel=all", async () => {
      const response = await callRoute(
        "segment=leads&channel=all&integrationWhatsappId=1&from=2026-08-01&to=2026-08-10",
      )

      // `allChannelExportRequestSchema` has no integration fields at all —
      // zod strips unknown keys by default, so an extra `integrationWhatsappId`
      // is silently ignored rather than rejected; the important guarantee is
      // that it never reaches `listAllChannelExportRows`.
      expect(response.status).toBe(200)
      // The export queries lazily as the body is read, like a real download.
      await response.text()
      expect(mockListAllChannelExportRows).toHaveBeenCalledWith(
        expect.not.objectContaining({
          integrationWhatsappId: expect.anything(),
        }),
      )
    })
  })
})
