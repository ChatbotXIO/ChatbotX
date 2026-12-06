import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listByWorkspace: vi.fn(),
  findByInbox: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiDestinationRepository: {
    listByWorkspace: mocks.listByWorkspace,
    findByInbox: mocks.findByInbox,
  },
}))

const { resolveMetaDestination, selectConnectedDestination } = await import(
  "../src/meta-conversions/destination"
)

const row = (inboxId: string, overrides: object = {}) => ({
  channel: "messenger" as const,
  integrationId: `i-${inboxId}`,
  inboxId,
  datasetId: "ds",
  capiDisconnectedAt: null,
  hasCapiAccessToken: true,
  hasCapiScope: false,
  ...overrides,
})

beforeEach(() => {
  vi.resetAllMocks()
})

describe("resolveMetaDestination", () => {
  test("reads the integration through its inbox, inside the workspace", async () => {
    mocks.findByInbox.mockResolvedValue(row("21"))

    const destination = await resolveMetaDestination({
      workspaceId: "1",
      destinationKey: "meta:messenger:21",
    })

    expect(destination).toMatchObject({
      destinationKey: "meta:messenger:21",
      integrationId: "i-21",
      connection: "connected",
    })
    expect(mocks.findByInbox).toHaveBeenCalledWith({
      channel: "messenger",
      workspaceId: "1",
      inboxId: "21",
    })
  })

  test("a malformed key, an integration-only key and an inbox of no workspace integration resolve to nothing", async () => {
    mocks.findByInbox.mockResolvedValue(null)

    expect(
      await resolveMetaDestination({
        workspaceId: "1",
        destinationKey: "bogus",
      }),
    ).toBeNull()
    expect(
      await resolveMetaDestination({
        workspaceId: "1",
        destinationKey: "meta:messenger:integration:5",
      }),
    ).toBeNull()
    expect(
      await resolveMetaDestination({
        workspaceId: "1",
        destinationKey: "meta:messenger:99",
      }),
    ).toBeNull()
    expect(mocks.findByInbox).toHaveBeenCalledTimes(1)
  })
})

describe("selectConnectedDestination", () => {
  test("defaults to the only connected destination", async () => {
    mocks.listByWorkspace.mockResolvedValue([
      row("21"),
      row("22", { datasetId: null }),
      row("23", { capiDisconnectedAt: new Date() }),
    ])

    const destination = await selectConnectedDestination({ workspaceId: "1" })

    expect(destination.destinationKey).toBe("meta:messenger:21")
  })

  test("with several connected, destinationRequired lists every valid key", async () => {
    mocks.listByWorkspace.mockResolvedValue([row("21"), row("22")])

    await expect(
      selectConnectedDestination({ workspaceId: "1" }),
    ).rejects.toMatchObject({
      code: "destinationRequired",
      message: expect.stringContaining("meta:messenger:21, meta:messenger:22"),
    })
  })

  test("with many connected, the message names the first 10 and points at the list", async () => {
    mocks.listByWorkspace.mockResolvedValue(
      Array.from({ length: 25 }, (_, index) => row(String(100 + index))),
    )

    const error = await selectConnectedDestination({
      workspaceId: "1",
    }).catch((caught: unknown) => caught)

    expect(error).toMatchObject({ code: "destinationRequired" })
    const { message } = error as Error
    expect(message).toContain("meta:messenger:109")
    expect(message).not.toContain("meta:messenger:110")
    expect(message).toContain("25 are connected")
    expect(message).toContain("conversionDestinations.list")
  })

  test("with none connected it says so", async () => {
    mocks.listByWorkspace.mockResolvedValue([row("21", { datasetId: null })])

    await expect(
      selectConnectedDestination({ workspaceId: "1" }),
    ).rejects.toMatchObject({
      code: "destinationNotConnected",
    })
  })

  test("a named destination must exist in the workspace and be connected", async () => {
    mocks.findByInbox
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(row("21", { datasetId: null }))

    await expect(
      selectConnectedDestination({
        workspaceId: "1",
        destinationKey: "meta:messenger:99",
      }),
    ).rejects.toMatchObject({
      code: "destinationNotFound",
      httpStatusCode: 404,
    })
    await expect(
      selectConnectedDestination({
        workspaceId: "1",
        destinationKey: "meta:messenger:21",
      }),
    ).rejects.toMatchObject({ code: "destinationNotConnected" })
    expect(mocks.listByWorkspace).not.toHaveBeenCalled()
  })
})
