import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findInboxIds: vi.fn(),
  resolveLabels: vi.fn(),
  listByInboxIds: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  conversionEventRepository: {
    findInboxIds: mocks.findInboxIds,
    resolveLabels: mocks.resolveLabels,
  },
  metaCapiDestinationRepository: { listByInboxIds: mocks.listByInboxIds },
}))

const { destinationRefKey } = await import("../src/conversions/destination-key")
const {
  resolveDestinations,
  resolveInboxDestinations,
  resolveIntegrationDestinations,
} = await import("../src/conversions/destination-ref")
const { withRuleDestinations } = await import(
  "../src/ads-conversion/rule-destination"
)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findInboxIds.mockImplementation(
    async ({ integrationIds }: { integrationIds: string[] }) =>
      new Map(
        integrationIds.map((id) => [id, id === "gone" ? null : `inbox-${id}`]),
      ),
  )
  mocks.resolveLabels.mockResolvedValue({
    destinations: {
      "messenger:inbox-201": "Shop A",
      "whatsapp:inbox-301": "+84 90",
    },
  })
})

describe("resolveIntegrationDestinations", () => {
  test("names every integration with one keyed read per channel and one of the names", async () => {
    const refs = await resolveIntegrationDestinations("ws", [
      { channel: "messenger", integrationId: "201" },
      { channel: "messenger", integrationId: "202" },
      { channel: "whatsapp", integrationId: "301" },
    ])

    expect(mocks.findInboxIds).toHaveBeenCalledTimes(2)
    expect(mocks.resolveLabels).toHaveBeenCalledTimes(1)
    expect(refs.get(destinationRefKey("messenger", "201"))).toEqual({
      key: "meta:messenger:inbox-201",
      kind: "messengerPage",
      name: "Shop A",
    })
    expect(refs.get(destinationRefKey("whatsapp", "301"))).toEqual({
      key: "meta:whatsapp:inbox-301",
      kind: "whatsappNumber",
      name: "+84 90",
    })
    expect(
      refs.get(destinationRefKey("messenger", "202"))?.name,
      "an inbox with no label has no name",
    ).toBeNull()
  })

  test("an integration whose inbox is gone keeps the history key and has no name", async () => {
    const refs = await resolveIntegrationDestinations("ws", [
      { channel: "instagram", integrationId: "gone" },
    ])

    expect(refs.get(destinationRefKey("instagram", "gone"))).toEqual({
      key: "meta:instagram:integration:gone",
      kind: "instagramAccount",
      name: null,
    })
  })

  test("nothing is read for no integrations", async () => {
    await resolveIntegrationDestinations("ws", [])

    expect(mocks.findInboxIds).not.toHaveBeenCalled()
  })
})

describe("resolveInboxDestinations", () => {
  test("names the destination of each inbox", async () => {
    const refs = await resolveInboxDestinations("ws", [
      { channel: "messenger", inboxId: "inbox-201" },
    ])

    expect(refs.get("messenger:inbox-201")).toEqual({
      key: "meta:messenger:inbox-201",
      kind: "messengerPage",
      name: "Shop A",
    })
  })
})

describe("withRuleDestinations", () => {
  const rule = (overrides: Record<string, unknown>) => ({
    id: "1",
    channel: "messenger",
    integrationWhatsappId: null,
    integrationMessengerId: null,
    integrationInstagramId: null,
    ...overrides,
  })

  test("adds the named destination to every rule of the page", async () => {
    const rules = [
      rule({ id: "1", integrationMessengerId: "201" }),
      rule({ id: "2", channel: "whatsapp", integrationWhatsappId: "301" }),
    ]

    const named = await withRuleDestinations("ws", rules as never)

    expect(named.map((item) => item.destination?.name)).toEqual([
      "Shop A",
      "+84 90",
    ])
  })

  test("a rule on a channel with no integration has no destination", async () => {
    const named = await withRuleDestinations("ws", [
      rule({ channel: "facebook" }),
    ] as never)

    expect(named[0]?.destination).toBeNull()
  })
})

describe("resolveDestinations with a destination key past the bigint range", () => {
  test.each([
    "meta:messenger:999999999999999999999999",
    "meta:whatsapp:integration:9223372036854775808",
    "googleAds:9223372036854775808",
  ])("%j is an unknown destination and no query runs", async (key) => {
    await expect(
      resolveDestinations({ workspaceId: "ws", destinationKeys: [key] }),
    ).rejects.toMatchObject({ code: "destinationNotFound" })
    expect(mocks.listByInboxIds).not.toHaveBeenCalled()
  })
})
