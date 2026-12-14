import { beforeEach, describe, expect, test, vi } from "vitest"

const deleteRequest = vi.fn()

vi.mock("../src/lib/http-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/http-client")>()
  return {
    ...actual,
    getInstagramGraphClient: () => ({ delete: deleteRequest }),
  }
})

const { deleteProfileFields } = await import("../src/apis/page")

const contextFor = (loginType?: "direct" | "unified") =>
  ({
    auth: {
      tokens: { accessToken: "token" },
      metadata: { igId: "17841437719636307", version: "v25.0", loginType },
    },
  }) as never

const sentFields = () =>
  (deleteRequest.mock.calls[0]?.[1] as { json: { fields: string[] } }).json
    .fields

describe("deleteProfileFields", () => {
  beforeEach(() => {
    deleteRequest.mockReset()
    deleteRequest.mockResolvedValue({ result: "success" })
  })

  test("a Unified Login channel sends the lower-case names graph.facebook.com accepts", async () => {
    await deleteProfileFields({
      ctx: contextFor("unified"),
      fields: ["ICE_BREAKERS", "PERSISTENT_MENU"],
    })

    expect(deleteRequest).toHaveBeenCalledWith(
      "v25.0/17841437719636307/messenger_profile",
      expect.anything(),
    )
    expect(sentFields()).toEqual(["ice_breakers", "persistent_menu"])
  })

  test("a direct Instagram Login channel keeps the names it always sent", async () => {
    await deleteProfileFields({
      ctx: contextFor("direct"),
      fields: ["ICE_BREAKERS", "PERSISTENT_MENU"],
    })

    expect(sentFields()).toEqual(["ICE_BREAKERS", "PERSISTENT_MENU"])
  })

  test("a legacy channel without a login type is treated as direct", async () => {
    await deleteProfileFields({
      ctx: contextFor(),
      fields: ["PERSISTENT_MENU"],
    })

    expect(sentFields()).toEqual(["PERSISTENT_MENU"])
  })
})
