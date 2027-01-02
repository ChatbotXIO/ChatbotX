import { initialDiscoveryState } from "@chatbotx.io/business/contact-info-discovery"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ bulkImportMessages: vi.fn() }))

vi.mock("@chatbotx.io/business/coexist/historical-message-import", () => ({
  bulkImportMessages: mocks.bulkImportMessages,
}))

import { importInstagramMessagePage } from "../src/coexist/instagram-message-import"
import {
  buildHistoricalMessage,
  type GraphHistoryMessage,
  toDiscoveryRow,
} from "../src/coexist/instagram-normalize"
import type { PullCoexistAdapter } from "../src/coexist/pull-adapter"

const IG_ID = "ig-business"
const PEER_ID = "ig-customer"
const CUTOFF = new Date("2026-01-01T00:00:00.000Z")
const OLD = "2025-01-01T00:00:00.000Z"
const RECENT = "2026-06-01T00:00:00.000Z"

type Context = Record<string, never>

// Both Instagram adapters map messages with these two shared functions.
const adapter = {
  toHistoricalMessage: ({ message, cutoff, totalMessagesSeen }) =>
    buildHistoricalMessage({
      message,
      igId: IG_ID,
      cutoff,
      totalMessagesSeen,
    }),
  toDiscoveryRow: ({ message, peerId }) => toDiscoveryRow({ message, peerId }),
} as PullCoexistAdapter<Context, { id: string }, GraphHistoryMessage>

const customer = (id: string, message: string, created_time: string) => ({
  id,
  message,
  from: { id: PEER_ID },
  created_time,
})
const filler = (count: number, created_time: string) =>
  Array.from({ length: count }, (_, index) =>
    customer(`filler-${created_time}-${index}`, "hello there", created_time),
  )

const importPages = (
  pages: GraphHistoryMessage[][],
  overrides: { discovery?: ReturnType<typeof initialDiscoveryState> } = {},
) =>
  importInstagramMessagePage({
    adapter,
    context: {},
    aiReadsSyncedHistory: false,
    workspaceId: "ws-1",
    runId: "run-1",
    link: { contactInboxId: "ci", contactId: "c", conversationId: "conv" },
    pages,
    peerId: PEER_ID,
    discovery: overrides.discovery ?? initialDiscoveryState(),
    defaultCountry: "VN",
    cutoff: CUTOFF,
    totalSeen: 0,
    idFactory: (() => "id") as never,
  })

const writtenCall = () => mocks.bulkImportMessages.mock.calls[0][0]

describe("importInstagramMessagePage", () => {
  beforeEach(() => {
    mocks.bulkImportMessages.mockReset()
    mocks.bulkImportMessages.mockResolvedValue({
      importedMessages: 0,
      skippedMessages: 0,
      newestMessageAt: null,
      oldestMessageAt: null,
      newestIncomingMessageAt: null,
      newestMessageId: null,
      firstCustomerMessageAt: null,
    })
  })

  test("reads a customer message that is not stored (older than the window, past the newest 100)", async () => {
    const phoneRow = customer("m-phone", "call me 0912 345 678", OLD)

    const result = await importPages([
      [...filler(100, RECENT), ...filler(1, OLD), phoneRow],
    ])

    expect(
      writtenCall().messages.map((m: { sourceId: string }) => m.sourceId),
    ).not.toContain("m-phone")
    expect(writtenCall().contactEnrichment).toEqual({
      phoneNumber: "+84912345678",
    })
    expect(result.discovery.found).toEqual({ phoneNumber: "+84912345678" })
  })

  test("stores exactly what it stored before: the discovery read does not change the stored messages", async () => {
    const page = [
      customer("m-new", "new message", RECENT),
      {
        id: "m-business",
        message: "reply",
        from: { id: IG_ID },
        created_time: RECENT,
      },
      { id: "m-ref-only" },
    ]

    await importPages([page])

    expect(writtenCall().messages).toEqual([
      expect.objectContaining({ sourceId: "m-new", messageType: "incoming" }),
      expect.objectContaining({
        sourceId: "m-business",
        messageType: "outgoing",
      }),
    ])
  })

  test.each([
    ["the account's own reply", { id: IG_ID }],
    ["another participant", { id: "someone-else" }],
    ["a message without an author", undefined],
  ])("ignores %s", async (_name, from) => {
    await importPages([
      [
        {
          id: "m-1",
          message: "Hotline 0901 234 568",
          from,
          created_time: RECENT,
        },
      ],
    ])

    expect(writtenCall().contactEnrichment).toEqual({})
  })

  test("counts the pages past the window once per provider page", async () => {
    const pages = [
      filler(101, OLD),
      ...Array.from({ length: 10 }, () => filler(1, OLD)),
    ]
    pages[10] = [customer("m-late", "call me 0912 345 678", OLD)]

    const result = await importPages(pages)

    expect(writtenCall().contactEnrichment).toEqual({})
    expect(result.discovery.pagesPastWindow).toBe(10)
  })

  test("returns the new state and writes nothing twice when the next call carries it", async () => {
    const first = await importPages([
      [customer("m-1", "call me 0912 345 678", RECENT)],
    ])
    mocks.bulkImportMessages.mockClear()

    await importPages([[customer("m-2", "again 0987 654 321", RECENT)]], {
      discovery: first.discovery,
    })

    expect(writtenCall().contactEnrichment).toEqual({})
  })

  test("a failed write throws before any state is returned", async () => {
    mocks.bulkImportMessages.mockRejectedValueOnce(new Error("db down"))
    const discovery = initialDiscoveryState()

    await expect(
      importPages([[customer("m-1", "call me 0912 345 678", RECENT)]], {
        discovery,
      }),
    ).rejects.toThrow("db down")
    expect(discovery).toEqual(initialDiscoveryState())
  })

  test("reports how many messages it read across all pages", async () => {
    const result = await importPages([filler(3, RECENT), filler(2, RECENT)])

    expect(result.messagesRead).toBe(5)
  })
})
