import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ latest: vi.fn(), list: vi.fn() }))

vi.mock("@chatbotx.io/database/repositories", () => ({
  socialPostRepository: { latestPostDestinationIds: mocks.latest },
}))

vi.mock("../src/publish-destination/service", () => ({
  publishDestinationService: { list: mocks.list },
}))

const { DestinationChoiceError } = await import("../src/errors")
const { resolveDestinations } = await import(
  "../src/social-post-ai/destinations"
)
const { callKey } = await import("../src/social-post/hash")

const W = "w1"
const destination = (
  id: string,
  name: string,
  provider: string,
  state = "ready",
) => ({ id, name, provider, state })

beforeEach(() => {
  vi.resetAllMocks()
  mocks.latest.mockResolvedValue([])
  mocks.list.mockResolvedValue({
    destinations: [
      destination("1", "Cafe Muoi", "facebook"),
      destination("2", "cafe.muoi", "instagram"),
      destination("3", "Old page", "facebook", "needsReconnect"),
    ],
    truncated: false,
  })
})

describe("resolveDestinations", () => {
  test("omitted with no post yet means every ready destination, and only those", async () => {
    expect(await resolveDestinations({ workspaceId: W })).toEqual(["1", "2"])
    expect(mocks.list).toHaveBeenCalledWith({
      connectedOnly: true,
      workspaceId: W,
    })
  })

  test("omitted means the destinations of the most recent post that are still ready", async () => {
    mocks.latest.mockResolvedValue(["2", "3", "99"])

    expect(await resolveDestinations({ workspaceId: W })).toEqual(["2"])
    expect(mocks.latest).toHaveBeenCalledWith({ workspaceId: W })
  })

  test("omitted falls back to every ready destination when none of the last post's is ready", async () => {
    mocks.latest.mockResolvedValue(["3"])

    expect(await resolveDestinations({ workspaceId: W })).toEqual(["1", "2"])
  })

  test("a list that was sent never reads the last post", async () => {
    await resolveDestinations({ destinations: ["1"], workspaceId: W })

    expect(mocks.latest).not.toHaveBeenCalled()
  })

  test("takes ids, names in any case and network names, without duplicates", async () => {
    expect(
      await resolveDestinations({
        destinations: ["1", "CAFE.MUOI", "instagram", "facebook"],
        workspaceId: W,
      }),
    ).toEqual(["1", "2"])
  })

  test("an id that is not this workspace's is 404", async () => {
    await expect(
      resolveDestinations({ destinations: ["999"], workspaceId: W }),
    ).rejects.toMatchObject({ code: "notFound", httpStatusCode: 404 })
  })

  test("a name that matches nothing is 422 with the connected destinations as structured options and a fix", async () => {
    const error = await resolveDestinations({
      destinations: ["tiktok"],
      workspaceId: W,
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(DestinationChoiceError)
    expect(error).toMatchObject({
      code: "destinationUnmatched",
      fix: expect.stringContaining("publishDestinations.list"),
      httpStatusCode: 422,
      options: [
        { channel: "facebook", id: "1", name: "Cafe Muoi" },
        { channel: "instagram", id: "2", name: "cafe.muoi" },
        { channel: "facebook", id: "3", name: "Old page" },
      ],
    })
  })

  test("a name shared by two pages is 422 with their ids, even when the names hold ; : or (", async () => {
    mocks.list.mockResolvedValue({
      destinations: [
        destination("1", "Cafe; Bar: (VN)", "facebook"),
        destination("2", "cafe; bar: (vn)", "facebook"),
      ],
      truncated: false,
    })

    const error = await resolveDestinations({
      destinations: ["CAFE; BAR: (VN)"],
      workspaceId: W,
    }).catch((caught: unknown) => caught)

    expect(error).toMatchObject({
      code: "destinationAmbiguous",
      httpStatusCode: 422,
      options: [
        { channel: "facebook", id: "1", name: "Cafe; Bar: (VN)" },
        { channel: "facebook", id: "2", name: "cafe; bar: (vn)" },
      ],
    })
    expect((error as Error).message).not.toContain("1:")
  })

  test("no ready destination at all is 422 with a generic fix and the connect page", async () => {
    mocks.list.mockResolvedValue({
      destinations: [destination("3", "Old", "facebook", "needsReconnect")],
      truncated: false,
    })

    await expect(resolveDestinations({ workspaceId: W })).rejects.toMatchObject(
      {
        code: "noDestinationReady",
        fix: "Connect a page or account to post to, then call again.",
        httpStatusCode: 422,
        url: "/space/w1/posts/connect",
      },
    )
  })
})

describe("callKey", () => {
  const request = { from: { text: "salted coffee" } }

  test("without a key, the same caller and request is the same call; a change of either is not", async () => {
    const base = { caller: "token:1", procedure: "suggestIdeas", request }

    expect(await callKey(base)).toBe(await callKey({ ...base }))
    expect(await callKey({ ...base, caller: "token:2" })).not.toBe(
      await callKey(base),
    )
    expect(await callKey({ ...base, request: { from: {} } })).not.toBe(
      await callKey(base),
    )
    expect(await callKey({ ...base, procedure: "autoDraft" })).not.toBe(
      await callKey(base),
    )
  })

  test("a sent key names the call whatever the request, still scoped to the caller", async () => {
    const base = {
      caller: "user:1",
      idempotencyKey: "k1",
      procedure: "suggestIdeas",
    }

    expect(await callKey({ ...base, request })).toBe(
      await callKey({ ...base, request: { from: {} } }),
    )
    expect(await callKey({ ...base, caller: "user:2", request })).not.toBe(
      await callKey({ ...base, request }),
    )
  })
})
