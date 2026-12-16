import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { elevenlabsConnectionProvider } from "../../connection/credential-providers"
import { verifyElevenLabsApiKey } from "../verify"

const { MockHTTPError, mockKyGet } = vi.hoisted(() => {
  class MockHTTPError extends Error {
    readonly response: { status: number }

    constructor(status: number) {
      super(`HTTP ${status}`)
      this.response = { status }
    }
  }
  return { MockHTTPError, mockKyGet: vi.fn() }
})

vi.mock("ky", () => ({
  default: { get: mockKyGet },
  HTTPError: MockHTTPError,
  isHTTPError: (error: unknown) => error instanceof MockHTTPError,
  isNetworkError: () => false,
  isTimeoutError: () => false,
}))

describe("verifyElevenLabsApiKey", () => {
  beforeEach(() => {
    mockKyGet.mockReset()
  })

  test("a 200 from the free voice search is valid, and nothing is generated", async () => {
    mockKyGet.mockResolvedValueOnce({})

    await expect(verifyElevenLabsApiKey("xi-1")).resolves.toBe("valid")

    expect(mockKyGet).toHaveBeenCalledWith(
      "https://api.elevenlabs.io/v2/voices",
      expect.objectContaining({
        headers: { "xi-api-key": "xi-1" },
        searchParams: { include_total_count: false, page_size: 1 },
      }),
    )
  })

  test.each([401, 403])("%s is invalid", async (status) => {
    mockKyGet.mockRejectedValueOnce(new MockHTTPError(status))
    await expect(verifyElevenLabsApiKey("xi-1")).resolves.toBe("invalid")
  })

  test.each([400, 500])("%s is inconclusive, never invalid", async (status) => {
    mockKyGet.mockRejectedValueOnce(new MockHTTPError(status))
    await expect(verifyElevenLabsApiKey("xi-1")).resolves.toBe("unknown")
    expect(mockKyGet).toHaveBeenCalledTimes(1)
  })

  describe("a 429", () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    test("is asked once more after about a second", async () => {
      mockKyGet
        .mockRejectedValueOnce(new MockHTTPError(429))
        .mockResolvedValueOnce({})
      const result = verifyElevenLabsApiKey("xi-1")
      await vi.advanceTimersByTimeAsync(1100)
      await expect(result).resolves.toBe("valid")
      expect(mockKyGet).toHaveBeenCalledTimes(2)
    })

    test("is inconclusive when the second answer is a 429 too", async () => {
      mockKyGet.mockRejectedValue(new MockHTTPError(429))
      const result = verifyElevenLabsApiKey("xi-1")
      await vi.advanceTimersByTimeAsync(1100)
      await expect(result).resolves.toBe("unknown")
      expect(mockKyGet).toHaveBeenCalledTimes(2)
    })
  })

  test("a network error is inconclusive", async () => {
    mockKyGet.mockRejectedValueOnce(new Error("ECONNRESET"))
    await expect(verifyElevenLabsApiKey("xi-1")).resolves.toBe("unknown")
  })
})

describe("elevenlabsConnectionProvider", () => {
  beforeEach(() => {
    mockKyGet.mockReset()
  })

  test("a rejected key is refused, an unreadable answer is an error, a good key becomes a secretText auth", async () => {
    const fromCredentials = (apiKey: string) => {
      if (!elevenlabsConnectionProvider.fromCredentials) {
        throw new Error("fromCredentials is missing")
      }
      return elevenlabsConnectionProvider.fromCredentials({ apiKey })
    }
    mockKyGet.mockRejectedValueOnce(new MockHTTPError(401))
    await expect(fromCredentials("bad")).rejects.toThrow(
      "Invalid ElevenLabs API key",
    )

    mockKyGet.mockRejectedValueOnce(new MockHTTPError(500))
    await expect(fromCredentials("x")).rejects.toThrow("Unable to verify")

    mockKyGet.mockResolvedValueOnce({})
    await expect(fromCredentials("good")).resolves.toMatchObject({
      secretText: "good",
    })
  })
})
