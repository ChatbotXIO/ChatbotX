import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { seedanceConnectionProvider } from "../../connection/credential-providers"
import { verifySeedanceApiKey } from "../verify"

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

describe("verifySeedanceApiKey", () => {
  beforeEach(() => {
    mockKyGet.mockReset()
  })

  test("a 200 from the free list-tasks call is valid, and it starts no task", async () => {
    mockKyGet.mockResolvedValueOnce({})

    await expect(verifySeedanceApiKey("sk-1", "byteplus")).resolves.toBe(
      "valid",
    )

    expect(mockKyGet).toHaveBeenCalledWith(
      "https://ark.ap-southeast.bytepluses.com/api/v3/contents/generations/tasks?page_size=1",
      expect.objectContaining({
        headers: { Authorization: "Bearer sk-1" },
      }),
    )
  })

  test("an EvoLink key is checked by its free balance call, and never sent to BytePlus", async () => {
    mockKyGet.mockResolvedValueOnce({})

    await expect(verifySeedanceApiKey("sk-1", "evolink")).resolves.toBe("valid")

    expect(mockKyGet).toHaveBeenCalledExactlyOnceWith(
      "https://api.evolink.ai/v1/credits",
      expect.objectContaining({ headers: { Authorization: "Bearer sk-1" } }),
    )
  })

  test.each([401, 403])("%s is invalid", async (status) => {
    mockKyGet.mockRejectedValueOnce(new MockHTTPError(status))
    await expect(verifySeedanceApiKey("sk-1", "byteplus")).resolves.toBe(
      "invalid",
    )
  })

  test.each([400, 500])("%s is inconclusive, never invalid", async (status) => {
    mockKyGet.mockRejectedValueOnce(new MockHTTPError(status))
    await expect(verifySeedanceApiKey("sk-1", "byteplus")).resolves.toBe(
      "unknown",
    )
    expect(mockKyGet).toHaveBeenCalledTimes(1)
  })

  describe("a 429 (the call is rate limited)", () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    test("is asked once more after about a second, and a 200 then is valid", async () => {
      mockKyGet
        .mockRejectedValueOnce(new MockHTTPError(429))
        .mockResolvedValueOnce({})
      const result = verifySeedanceApiKey("sk-1", "byteplus")
      await vi.advanceTimersByTimeAsync(1100)
      await expect(result).resolves.toBe("valid")
      expect(mockKyGet).toHaveBeenCalledTimes(2)
    })

    test("is inconclusive when the second answer is a 429 too, with no third ask", async () => {
      mockKyGet.mockRejectedValue(new MockHTTPError(429))
      const result = verifySeedanceApiKey("sk-1", "byteplus")
      await vi.advanceTimersByTimeAsync(1100)
      await expect(result).resolves.toBe("unknown")
      expect(mockKyGet).toHaveBeenCalledTimes(2)
    })

    test("a 401 on the second ask is invalid", async () => {
      mockKyGet
        .mockRejectedValueOnce(new MockHTTPError(429))
        .mockRejectedValueOnce(new MockHTTPError(401))
      const result = verifySeedanceApiKey("sk-1", "byteplus")
      await vi.advanceTimersByTimeAsync(1100)
      await expect(result).resolves.toBe("invalid")
    })
  })

  test("a network error is inconclusive", async () => {
    mockKyGet.mockRejectedValueOnce(new Error("ECONNRESET"))
    await expect(verifySeedanceApiKey("sk-1", "byteplus")).resolves.toBe(
      "unknown",
    )
  })
})

const fromCredentials = (credentials: {
  apiKey: string
  vendor?: "byteplus" | "evolink"
}) => {
  if (!seedanceConnectionProvider.fromCredentials) {
    throw new Error("fromCredentials is missing")
  }
  return seedanceConnectionProvider.fromCredentials(credentials)
}

describe("seedanceConnectionProvider", () => {
  beforeEach(() => {
    mockKyGet.mockReset()
  })

  test("a rejected key is refused, an unreadable answer is an error, a good key becomes a secretText auth", async () => {
    mockKyGet.mockRejectedValueOnce(new MockHTTPError(401))
    await expect(fromCredentials({ apiKey: "bad" })).rejects.toThrow(
      "Invalid Seedance API key",
    )

    mockKyGet.mockRejectedValueOnce(new MockHTTPError(500))
    await expect(fromCredentials({ apiKey: "x" })).rejects.toThrow(
      "Unable to verify",
    )

    mockKyGet.mockResolvedValueOnce({})
    await expect(fromCredentials({ apiKey: "good" })).resolves.toMatchObject({
      secretText: "good",
      vendor: "byteplus",
    })
  })

  test("the vendor is stored with the key, and a later check asks that vendor", async () => {
    mockKyGet.mockResolvedValue({})
    const auth = await fromCredentials({ apiKey: "good", vendor: "evolink" })
    expect(auth).toMatchObject({ secretText: "good", vendor: "evolink" })

    await seedanceConnectionProvider.verify({ auth } as never)

    expect(mockKyGet).toHaveBeenLastCalledWith(
      "https://api.evolink.ai/v1/credits",
      expect.anything(),
    )
  })
})
