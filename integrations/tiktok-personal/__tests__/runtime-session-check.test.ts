import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { describe, expect, it, vi } from "vitest"
import { TIKTOK_SESSION_INVALID_CODE } from "../src/lib/error-mapper"
import { checkSession } from "../src/runtime/listener"
import type { TiktokPersonalAuthValue } from "../src/schema"

const auth = {} as TiktokPersonalAuthValue

const sessionError = () =>
  new ChannelError("expired", ChannelErrorCategory.AUTH_FAILED, {
    code: TIKTOK_SESSION_INVALID_CODE,
  })

describe("checkSession", () => {
  it("is not expired while the session answers", async () => {
    const login = vi.fn()
    await expect(
      checkSession({ isAlive: async () => true }, auth, login),
    ).resolves.toBe(false)
    expect(login).not.toHaveBeenCalled()
  })

  it("is expired only when a fresh login confirms TikTok refused the session", async () => {
    await expect(
      checkSession({ isAlive: async () => false }, auth, () =>
        Promise.reject(sessionError()),
      ),
    ).resolves.toBe(true)
  })

  it("does not expire on a network failure (isAlive false, login fails on the network)", async () => {
    const networkError = new ChannelError(
      "TikTok request failed",
      ChannelErrorCategory.NETWORK_ERROR,
    )
    await expect(
      checkSession({ isAlive: async () => false }, auth, () =>
        Promise.reject(networkError),
      ),
    ).rejects.toBe(networkError)
  })

  it("does not expire when the confirming login succeeds", async () => {
    await expect(
      checkSession({ isAlive: async () => false }, auth, async () => ({})),
    ).resolves.toBe(false)
  })
})
