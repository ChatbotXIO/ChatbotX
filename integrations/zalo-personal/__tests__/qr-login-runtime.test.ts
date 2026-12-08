import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const loginQR = vi.hoisted(() => vi.fn())

vi.mock("../src/lib/client", () => ({
  createZaloClient: () => ({ loginQR }),
}))

vi.mock("../src/handlers/contact", () => ({
  fetchZaloProfile: vi.fn(),
}))

const { runZaloQrLogin, ZaloQrLoginError } = await import(
  "../src/runtime/qr-login"
)

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("runZaloQrLogin when Zalo never answers", () => {
  // zca-js hangs before its first callback: no `abort` action exists yet.
  beforeEach(() => {
    loginQR.mockReturnValue(new Promise(() => undefined))
  })

  it("ends as expired at the deadline", async () => {
    const result = runZaloQrLogin({ onEvent: vi.fn() })
    const assertion = expect(result).rejects.toMatchObject({
      reason: "expired",
    })

    await vi.advanceTimersByTimeAsync(3 * 60 * 1000)

    await assertion
    await expect(result).rejects.toBeInstanceOf(ZaloQrLoginError)
  })

  it("ends as cancelled when the caller aborts", async () => {
    const controller = new AbortController()
    const result = runZaloQrLogin({
      onEvent: vi.fn(),
      signal: controller.signal,
    })
    const assertion = expect(result).rejects.toMatchObject({
      reason: "cancelled",
    })

    controller.abort()

    await assertion
  })
})
