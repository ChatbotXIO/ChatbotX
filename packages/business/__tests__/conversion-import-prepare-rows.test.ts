import { beforeEach, describe, expect, test, vi } from "vitest"

// `prepareConversionImportRows` is what the import batch and the sample send
// share: its lookups run once for all rows, whatever their number. Database
// access is faked so the calls can be counted.

const mocks = vi.hoisted(() => ({
  loadOrderFieldsByNumber: vi.fn(),
  listForDestinationBySourceIds: vi.fn(),
  listNewestForDestinationByContacts: vi.fn(),
  listByIdentities: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  contactInboxRepository: {
    listForDestinationBySourceIds: mocks.listForDestinationBySourceIds,
    listNewestForDestinationByContacts:
      mocks.listNewestForDestinationByContacts,
  },
  contactRepository: { listByIdentities: mocks.listByIdentities },
}))
vi.mock("../src/ecommerce-settings/service", () => ({
  ecommerceSettingsService: {
    get: async () => ({ payments: { currency: "USD" } }),
  },
}))
vi.mock("../src/workspace/service", () => ({ workspaceService: {} }))
vi.mock("../src/meta-conversions/destination", () => ({
  listMetaDestinations: vi.fn(),
}))
vi.mock("../src/meta-conversions/order-fields", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/meta-conversions/order-fields")
  >()),
  loadOrderFieldsByNumber: mocks.loadOrderFieldsByNumber,
}))

const { prepareConversionImportRows } = await import(
  "../src/meta-conversions/conversion-event-import"
)
type Context = Parameters<typeof prepareConversionImportRows>[0]

const NOW = new Date("2026-11-20T12:00:00.000Z")
const ROW_COUNT = 20

const context: Context = {
  importId: "sample",
  claimToken: "sample",
  workspaceId: "ws-1",
  userId: null,
  destination: {
    channel: "messenger",
    inboxId: "inbox-1",
    integrationId: "int-1",
    metaResourceId: "page-1",
  } as Context["destination"],
  targetCountry: "US",
  orderEventDedup: "perSource",
  settings: { allowDuplicates: false, dryRun: true },
  now: NOW,
  storeCurrency: async () => "USD",
  seenSourceKeys: new Set(),
  seenOrderOccurrences: new Set(),
}

const rows = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    rowNumber: index + 2,
    eventName: "purchase",
    occurredAt: new Date("2026-11-19T12:00:00.000Z"),
    email: `buyer${index}@example.com`,
    psid: `psid-${index}`,
    orderNumber: index + 1,
    eventId: `e-${index}`,
  }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.loadOrderFieldsByNumber.mockResolvedValue(new Map())
  mocks.listForDestinationBySourceIds.mockResolvedValue([])
  mocks.listNewestForDestinationByContacts.mockResolvedValue([])
  mocks.listByIdentities.mockResolvedValue([])
})

describe("prepareConversionImportRows", () => {
  test("the lookups run once for all rows, not once per row", async () => {
    const results = await prepareConversionImportRows(context, rows(ROW_COUNT))

    expect(results).toHaveLength(ROW_COUNT)
    expect(mocks.listForDestinationBySourceIds).toHaveBeenCalledTimes(1)
    expect(mocks.listByIdentities).toHaveBeenCalledTimes(1)
    expect(mocks.listNewestForDestinationByContacts).toHaveBeenCalledTimes(1)
    expect(mocks.loadOrderFieldsByNumber).toHaveBeenCalledTimes(1)
    expect(mocks.loadOrderFieldsByNumber).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      orderNumbers: Array.from({ length: ROW_COUNT }, (_, index) => index + 1),
    })
  })

  test("with matching by email or phone off, no contact is looked up by the file's emails or phones", async () => {
    await prepareConversionImportRows(
      {
        ...context,
        settings: { ...context.settings, matchContactsByEmailOrPhone: false },
      },
      rows(3),
    )

    expect(mocks.listByIdentities).toHaveBeenCalledWith(
      expect.objectContaining({ emails: [], phoneNumbers: [] }),
    )
  })

  test("with matching by email or phone off, a WhatsApp destination looks up no chat by the file's ids (they are phone numbers)", async () => {
    await prepareConversionImportRows(
      {
        ...context,
        destination: { ...context.destination, channel: "whatsapp" },
        settings: { ...context.settings, matchContactsByEmailOrPhone: false },
      },
      rows(3),
    )

    expect(mocks.listForDestinationBySourceIds).toHaveBeenCalledWith(
      expect.objectContaining({ sourceIds: [] }),
    )
  })

  test("with matching by email or phone off, a Messenger destination still matches chats by PSID", async () => {
    await prepareConversionImportRows(
      {
        ...context,
        settings: { ...context.settings, matchContactsByEmailOrPhone: false },
      },
      rows(2),
    )

    expect(mocks.listForDestinationBySourceIds).toHaveBeenCalledWith(
      expect.objectContaining({ sourceIds: ["psid-0", "psid-1"] }),
    )
  })

  test("by default the file's emails are looked up among the contacts", async () => {
    await prepareConversionImportRows(context, rows(2))

    expect(mocks.listByIdentities).toHaveBeenCalledWith(
      expect.objectContaining({
        emails: expect.arrayContaining(["buyer0@example.com"]),
      }),
    )
  })

  test("the results follow the order of the rows, one refusal never hides the next", async () => {
    const [first, second] = await prepareConversionImportRows(context, [
      { rowNumber: 2, eventName: "purchase" },
      ...rows(1),
    ])

    expect(first?.ok).toBe(false)
    expect(second?.ok).toBe(false)
    expect(mocks.listByIdentities).toHaveBeenCalledTimes(1)
  })
})
