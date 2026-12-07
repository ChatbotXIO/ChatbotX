import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ resolveMetaDestination: vi.fn() }))

vi.mock("../src/meta-conversions/destination", () => ({
  resolveMetaDestination: mocks.resolveMetaDestination,
}))

const { resolveRuleColumns } = await import(
  "../src/ads-conversion/rule-destination"
)

const connected = {
  destinationKey: "meta:messenger:9",
  channel: "messenger",
  integrationId: "9",
  connection: "connected",
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe("resolveRuleColumns", () => {
  test("a destinationKey becomes the channel and the one integration column of that channel", async () => {
    mocks.resolveMetaDestination.mockResolvedValue(connected)

    await expect(
      resolveRuleColumns({
        workspaceId: "ws-1",
        destinationKey: "meta:messenger:9",
      }),
    ).resolves.toEqual({
      channel: "messenger",
      integrationWhatsappId: null,
      integrationMessengerId: "9",
      integrationInstagramId: null,
    })
    expect(mocks.resolveMetaDestination).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      destinationKey: "meta:messenger:9",
    })
  })

  test("a key that names nothing in the workspace is destinationNotFound", async () => {
    mocks.resolveMetaDestination.mockResolvedValue(null)

    await expect(
      resolveRuleColumns({ workspaceId: "ws-1", destinationKey: "x" }),
    ).rejects.toMatchObject({
      code: "destinationNotFound",
      httpStatusCode: 404,
    })
  })

  test("without a key the caller's channel is kept and the ids stay as sent", async () => {
    await expect(
      resolveRuleColumns({ workspaceId: "ws-1", channel: "whatsapp" }),
    ).resolves.toEqual({ channel: "whatsapp" })
    expect(mocks.resolveMetaDestination).not.toHaveBeenCalled()
  })

  test("neither a key nor a channel is destinationRequired", async () => {
    await expect(
      resolveRuleColumns({ workspaceId: "ws-1" }),
    ).rejects.toMatchObject({
      code: "destinationRequired",
      httpStatusCode: 422,
    })
  })
})
