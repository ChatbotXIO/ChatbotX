import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  listByWorkspace: vi.fn(),
  lockDestination: vi.fn(),
  listMetaDestinations: vi.fn(),
  transaction: vi.fn(),
  invalidate: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.transaction },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  adsConversionRuleRepository: {
    create: mocks.create,
    update: mocks.update,
    listByWorkspace: mocks.listByWorkspace,
    lockDestination: mocks.lockDestination,
  },
}))
vi.mock("../src/meta-conversions/destination", () => ({
  listMetaDestinations: mocks.listMetaDestinations,
}))
vi.mock("../src/ads-conversion/has-trigger-rule-cache", () => ({
  invalidateHasTriggerRuleCache: mocks.invalidate,
}))

import {
  getMetaOrderEvents,
  setMetaOrderEvents,
} from "../src/ads-conversion/order-event-rules"

const TX = { tx: true }
const editor = { kind: "member", userId: "9" } as const

const messenger = {
  destinationKey: "meta:messenger:11",
  channel: "messenger",
  integrationId: "21",
  connection: "connected",
}
const whatsapp = {
  destinationKey: "meta:whatsapp:12",
  channel: "whatsapp",
  integrationId: "22",
  connection: "connected",
}
const notConnectedInstagram = {
  destinationKey: "meta:instagram:13",
  channel: "instagram",
  integrationId: "23",
  connection: "missingDataset",
}

const rule = (overrides: Record<string, unknown>) => ({
  id: "500",
  workspaceId: "1",
  channel: "messenger",
  integrationWhatsappId: null,
  integrationMessengerId: "21",
  integrationInstagramId: null,
  integrationFacebookAdsId: null,
  eventType: "orderShipped",
  trigger: { type: "orderStatus", statuses: ["orderShipped"] },
  valueSource: "orderTotal",
  value: null,
  currency: null,
  frequency: "oncePerDay",
  enabled: true,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listMetaDestinations.mockResolvedValue([
    messenger,
    whatsapp,
    notConnectedInstagram,
  ])
  mocks.listByWorkspace.mockResolvedValue([])
  mocks.transaction.mockImplementation((run: (tx: unknown) => unknown) =>
    run(TX),
  )
})

describe("getMetaOrderEvents", () => {
  test("derives each milestone's state from the enabled rules of connected destinations", async () => {
    mocks.listByWorkspace.mockResolvedValue([
      rule({}),
      rule({
        id: "501",
        channel: "whatsapp",
        integrationMessengerId: null,
        integrationWhatsappId: "22",
      }),
      rule({ id: "502", eventType: "orderCreated" }),
      // A rule of a destination that is not connected does not count.
      rule({
        id: "503",
        eventType: "orderCanceled",
        channel: "instagram",
        integrationMessengerId: null,
        integrationInstagramId: "23",
      }),
      // Not an order-status trigger: not this page's milestone.
      rule({
        id: "504",
        eventType: "orderReturned",
        trigger: { type: "tagApplied", tagIds: ["1"] },
      }),
    ])

    const views = await getMetaOrderEvents("1")

    expect(mocks.listByWorkspace).toHaveBeenCalledWith("1", { enabled: true })
    expect(views).toEqual([
      { event: "orderCreated", state: "partial", enabledDestinations: 1 },
      { event: "orderShipped", state: "on", enabledDestinations: 2 },
      { event: "orderDelivered", state: "off", enabledDestinations: 0 },
      { event: "orderCanceled", state: "off", enabledDestinations: 0 },
      { event: "orderReturned", state: "off", enabledDestinations: 0 },
    ])
  })

  test("everything is off without a connected destination", async () => {
    mocks.listMetaDestinations.mockResolvedValue([notConnectedInstagram])
    const views = await getMetaOrderEvents("1")
    expect(views.every((view) => view.state === "off")).toBe(true)
  })
})

describe("setMetaOrderEvents", () => {
  test("creates the rule on every connected destination, under its lock", async () => {
    await setMetaOrderEvents({
      workspaceId: "1",
      events: { orderCreated: true },
      editor,
    })

    expect(mocks.lockDestination.mock.calls).toEqual([
      ["meta:messenger:11", TX],
      ["meta:whatsapp:12", TX],
    ])
    expect(mocks.create).toHaveBeenCalledTimes(2)
    expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: "1",
      channel: "messenger",
      integrationMessengerId: "21",
      integrationWhatsappId: null,
      eventType: "orderCreated",
      trigger: { type: "orderStatus", statuses: ["newOrder", "orderUnpaid"] },
      valueSource: "orderTotal",
      frequency: "oncePerDay",
      enabled: true,
      updatedById: "9",
    })
    expect(mocks.create.mock.calls[1]?.[0]).toMatchObject({
      channel: "whatsapp",
      integrationWhatsappId: "22",
    })
    expect(mocks.invalidate).toHaveBeenCalledWith("1")
  })

  test("leaves a destination alone when an enabled rule already reports the event", async () => {
    mocks.listByWorkspace.mockImplementation(
      (_workspaceId: string, filters: { channel?: string }) =>
        Promise.resolve(
          filters.channel === "messenger"
            ? [
                rule({
                  trigger: {
                    type: "orderStatus",
                    statuses: ["orderShipped", "orderConcluded"],
                  },
                }),
              ]
            : [],
        ),
    )

    await setMetaOrderEvents({
      workspaceId: "1",
      events: { orderShipped: true },
      editor,
    })

    expect(mocks.create).toHaveBeenCalledTimes(1)
    expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({
      channel: "whatsapp",
    })
  })

  test("re-enables the disabled rule this page made instead of adding one", async () => {
    mocks.listByWorkspace.mockImplementation(
      (_workspaceId: string, filters: { channel?: string }) =>
        Promise.resolve(
          filters.channel === "messenger" ? [rule({ enabled: false })] : [],
        ),
    )

    await setMetaOrderEvents({
      workspaceId: "1",
      events: { orderShipped: true },
      editor,
    })

    expect(mocks.update).toHaveBeenCalledWith(
      {
        id: "500",
        workspaceId: "1",
        values: { enabled: true, updatedById: "9", updatedVia: "member" },
      },
      TX,
    )
    expect(mocks.create).toHaveBeenCalledTimes(1)
  })

  test("turning off disables every enabled rule that reports the event, without deleting it", async () => {
    mocks.listByWorkspace.mockResolvedValue([
      rule({}),
      rule({ id: "501", eventType: "orderCreated" }),
    ])

    await setMetaOrderEvents({
      workspaceId: "1",
      events: { orderShipped: false },
      editor: { kind: "api" },
    })

    expect(mocks.update).toHaveBeenCalledTimes(1)
    expect(mocks.update).toHaveBeenCalledWith({
      id: "500",
      workspaceId: "1",
      values: { enabled: false, updatedById: null, updatedVia: "api" },
    })
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.invalidate).toHaveBeenCalledWith("1")
  })

  test("nothing changed, nothing invalidated", async () => {
    await setMetaOrderEvents({
      workspaceId: "1",
      events: { orderDelivered: false },
      editor,
    })
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.invalidate).not.toHaveBeenCalled()
  })
})
