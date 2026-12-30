import { beforeEach, describe, expect, test, vi } from "vitest"
import type { ContactCustomFieldValue } from "../src/schema"

const {
  mockBotFieldFindMany,
  mockContactCustomFieldFindMany,
  mockContactFindFirst,
} = vi.hoisted(() => ({
  mockBotFieldFindMany: vi.fn(),
  mockContactCustomFieldFindMany: vi.fn(),
  mockContactFindFirst: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  botFieldWorkspaceCacheTags: (workspaceId: string) => [
    "bot-fields",
    `bot-fields:${workspaceId}`,
  ],
  appointmentService: { findBy: vi.fn() },
  contactInboxService: {
    findLatestLastIncomingMessageAtByContactId: vi.fn(),
  },
  messageService: { listIncomingTextsByContactInbox: vi.fn() },
  resolveTenantSettings: vi.fn(),
  workspaceService: { find: vi.fn().mockResolvedValue(null) },
}))

vi.mock("@chatbotx.io/business/utils", () => ({
  getPublicFileUrl: (path: string, baseUrl: string) =>
    new URL(path, baseUrl).toString(),
}))

vi.mock("@chatbotx.io/business/coupon", () => ({
  couponService: { resolveCouponVariable: vi.fn() },
}))

// Pass-through cache: each test's mocked rows must flow fresh.
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: async (_key: string, fn: () => Promise<unknown>) => fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      contactModel: { findFirst: mockContactFindFirst },
      contactInboxModel: { findFirst: vi.fn() },
      contactCustomFieldModel: { findMany: mockContactCustomFieldFindMany },
      botFieldModel: { findMany: mockBotFieldFindMany },
    },
  },
}))

const { createBlankSafeResolver } = await import("../src")

const customField = (
  name: string,
  value: ContactCustomFieldValue["value"],
) => ({
  value,
  customField: { name, type: "text", description: null },
})

const resolver = () =>
  createBlankSafeResolver({ contactId: "1", contactInbox: null })

describe("createBlankSafeResolver", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockContactFindFirst.mockResolvedValue({
      id: "1",
      workspaceId: "9",
      firstName: "Jane",
      lastName: null,
      email: null,
      gender: "female",
      timezone: null,
    })
    mockBotFieldFindMany.mockResolvedValue([])
    mockContactCustomFieldFindMany.mockResolvedValue([
      customField("note", 'say "hi"\nplease'),
      customField("tricky", "{{email}} {{nope}}"),
      customField("blank", ""),
      customField("nothing", null as unknown as string),
    ])
  })

  test("returns text without variables unchanged and loads nothing", async () => {
    expect(await resolver()("plain {text}")).toBe("plain {text}")
    expect(mockContactFindFirst).not.toHaveBeenCalled()
  })

  test("turns a null, empty or unknown variable into an empty string", async () => {
    const resolve = resolver()

    expect(await resolve("[{{email}}]")).toBe("[]")
    expect(await resolve("[{{blank}}]")).toBe("[]")
    expect(await resolve("[{{nothing}}]")).toBe("[]")
    expect(await resolve("[{{unknown}}|{{ raw:unknown }}]")).toBe("[|]")
    expect(await resolve("hi {{first_name}}{{last_name}}!")).toBe("hi Jane!")
  })

  test("does not resolve a placeholder that a value contains", async () => {
    expect(await resolver()("{{tricky}} / {{email}}")).toBe(
      "{{email}} {{nope}} / ",
    )
  })

  test("escapes values for JSON when asked", async () => {
    const resolve = resolver()
    const text = '{"v":"{{note}}","x":"{{unknown}}"}'

    expect(JSON.parse(await resolve(text, { json: true }))).toEqual({
      v: 'say "hi"\nplease',
      x: "",
    })
    expect(await resolve("{{note}}")).toBe('say "hi"\nplease')
  })

  test("loads the contact once for every text it resolves", async () => {
    const resolve = resolver()

    await Promise.all([resolve("{{first_name}}"), resolve("{{note}}")])
    await resolve("{{first_name}}")

    expect(mockContactFindFirst).toHaveBeenCalledTimes(1)
  })
})
