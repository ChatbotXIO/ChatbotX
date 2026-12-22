import type { Context } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { contactHandlers } from "../src/handlers/contact"
import type { ZaloPersonalAuthValue } from "../src/schema"

const getUserInfo = vi.hoisted(() => vi.fn())
vi.mock("../src/lib/with-api", () => ({
  withZaloApi: (
    _ctx: unknown,
    call: (api: { getUserInfo: typeof getUserInfo }) => Promise<unknown>,
  ) => call({ getUserInfo }),
}))

const ctx = {} as Context<ZaloPersonalAuthValue>

const answerWith = (profile: Record<string, unknown>) =>
  getUserInfo.mockResolvedValue({
    changed_profiles: { u1_0: { displayName: "Lan", ...profile } },
  })

describe("zalo personal friendship snapshot", () => {
  beforeEach(() => {
    getUserInfo.mockReset()
  })

  it.each([
    [1, true],
    [0, false],
    [undefined, null],
    [2, null],
  ])("reads isFr %s as followsBusiness %s", async (isFr, expected) => {
    answerWith({ isFr })

    await expect(
      contactHandlers.getProfileSnapshot?.({
        ctx,
        data: { sourceId: "u1" },
      }),
    ).resolves.toEqual({
      followsBusiness: expected,
      businessFollowsContact: null,
      accountVerified: null,
      followerCount: null,
    })
  })

  it("fills the snapshot from the same getUserInfo call at contact creation", async () => {
    answerWith({ isFr: 1 })

    const contact = await contactHandlers.getProfile?.({
      ctx,
      data: { sourceId: "u1", includeProfileSnapshot: true },
    })

    expect(getUserInfo).toHaveBeenCalledTimes(1)
    expect(contact).toMatchObject({
      displayName: "Lan",
      profileSnapshot: { followsBusiness: true },
    })
  })

  it("adds no snapshot unless asked", async () => {
    answerWith({ isFr: 1 })

    const contact = await contactHandlers.getProfile?.({
      ctx,
      data: { sourceId: "u1" },
    })

    expect(contact).not.toHaveProperty("profileSnapshot")
  })
})
