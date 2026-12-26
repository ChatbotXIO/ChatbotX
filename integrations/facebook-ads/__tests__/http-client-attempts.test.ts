import { afterEach, describe, expect, test, vi } from "vitest"
import { facebookAdsGraphClient } from "../src/lib/http-client"

const answers = (...statuses: number[]) => {
  const queue = [...statuses]
  return vi.spyOn(globalThis, "fetch").mockImplementation(() => {
    const status = queue.shift() ?? 200
    return Promise.resolve(
      new Response(
        JSON.stringify(status === 200 ? { data: [] } : { error: { code: 2 } }),
        {
          status,
          headers: { "content-type": "application/json" },
        },
      ),
    )
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("Graph GET attempts (bulk sync)", () => {
  test("the first attempt and every retry are announced before they are sent", async () => {
    const fetch = answers(503, 200)
    const onAttempt = vi.fn().mockResolvedValue(undefined)

    await facebookAdsGraphClient.get("v27.0/act_1/ads", {
      attempts: { onAttempt },
    })

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(onAttempt).toHaveBeenCalledTimes(2)
  })

  test("with retries off a 5xx is one attempt, announced once, and the error comes back", async () => {
    const fetch = answers(503, 200)
    const onAttempt = vi.fn().mockResolvedValue(undefined)

    await expect(
      facebookAdsGraphClient.get("v27.0/act_1/ads", {
        attempts: { onAttempt, retryTransient: false },
      }),
    ).rejects.toThrow()

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(onAttempt).toHaveBeenCalledTimes(1)
  })

  test("a refused attempt sends nothing", async () => {
    const fetch = answers(200)
    const onAttempt = vi.fn().mockRejectedValue(new Error("budget closed"))

    await expect(
      facebookAdsGraphClient.get("v27.0/act_1/ads", {
        attempts: { onAttempt },
      }),
    ).rejects.toThrow("budget closed")

    expect(fetch).not.toHaveBeenCalled()
  })
})
