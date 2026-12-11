import { AI_VIDEO_TIMEOUT_MS } from "@chatbotx.io/database/partials"
import { SEEDANCE_MODEL_CAPABILITIES } from "@chatbotx.io/utils/video-models"
import { describe, expect, test, vi } from "vitest"
import {
  createSeedanceProvider,
  EXECUTION_EXPIRES_AFTER_SECONDS,
} from "../src/server/video/seedance"

const BASE = "https://ark.example.test/api/v3"
const MODEL = "dreamina-seedance-2-0-260128"
const signal = new AbortController().signal

const respond = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status })

const make = (fetchImpl: typeof fetch, model = MODEL) =>
  createSeedanceProvider({
    apiKey: "key-123",
    baseUrl: BASE,
    fetch: fetchImpl,
    model,
  })

const submitProps = {
  aspect: "9:16",
  audio: true,
  imageUrl: null,
  prompt: "A cup of coffee steams.",
  referenceImageUrls: [] as string[],
  resolution: "720p",
  seconds: 5,
  signal,
  watermark: false,
}

describe("seedance submit", () => {
  test("posts the documented body and returns the task id", async () => {
    const fetchMock = vi.fn(async () => respond(200, { id: "cgt-1" }))
    const provider = make(fetchMock as unknown as typeof fetch)
    await expect(provider.submit(submitProps)).resolves.toEqual({
      taskId: "cgt-1",
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ]
    expect(url).toBe(`${BASE}/contents/generations/tasks`)
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer key-123",
    )
    expect(JSON.parse(String(init.body))).toEqual({
      content: [{ text: "A cup of coffee steams.", type: "text" }],
      duration: 5,
      execution_expires_after: 3600,
      generate_audio: true,
      model: MODEL,
      ratio: "9:16",
      resolution: "720p",
      watermark: false,
    })
  })

  test("reference images are sent with role reference_image, and 2.5 models get omni_reference_task_type reference", async () => {
    const fetchMock = vi.fn(async () => respond(200, { id: "cgt-5" }))
    const urls = [
      "https://cdn.example.test/a.png",
      "data:image/png;base64,AAAA",
    ]
    await make(
      fetchMock as unknown as typeof fetch,
      "dreamina-seedance-2-5-260628",
    ).submit({ ...submitProps, referenceImageUrls: urls })
    const body = JSON.parse(
      String(
        (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body,
      ),
    )
    expect(body.content.slice(1)).toEqual(
      urls.map((url) => ({
        image_url: { url },
        role: "reference_image",
        type: "image_url",
      })),
    )
    expect(body.omni_reference_task_type).toBe("reference")
    // The chosen ratio is kept: reference-to-video has no `ratio` constraint.
    expect(body.ratio).toBe("9:16")

    fetchMock.mockClear()
    await make(fetchMock as unknown as typeof fetch).submit({
      ...submitProps,
      referenceImageUrls: urls,
    })
    const body20 = JSON.parse(
      String(
        (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body,
      ),
    )
    expect(body20).not.toHaveProperty("omni_reference_task_type")
  })

  test("a first frame together with reference images, or too many, is refused before any call", async () => {
    const fetchMock = vi.fn()
    const provider = make(fetchMock as unknown as typeof fetch)
    await expect(
      provider.submit({
        ...submitProps,
        imageUrl: "https://cdn.example.test/p.png",
        referenceImageUrls: ["https://cdn.example.test/a.png"],
      }),
    ).rejects.toMatchObject({ code: "videoOptionUnsupported" })
    await expect(
      provider.submit({
        ...submitProps,
        referenceImageUrls: Array.from(
          { length: 10 },
          () => "https://x.test/a.png",
        ),
      }),
    ).rejects.toMatchObject({ code: "videoOptionUnsupported" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("an unmapped provider error keeps our generic code and carries a safe detail", async () => {
    const error = await make((async () =>
      respond(400, {
        error: {
          code: "InvalidParameter",
          message: `bad value, Bearer abcdef0123456789 key-123 ${"x".repeat(400)}`,
        },
      })) as unknown as typeof fetch)
      .submit(submitProps)
      .catch((err: unknown) => err as { code: string; detail: string })
    expect(error.code).toBe("videoRejected")
    expect(error.detail.startsWith("InvalidParameter: bad value, ")).toBe(true)
    expect(error.detail).not.toContain("abcdef0123456789")
    expect(error.detail).not.toContain("key-123")
    expect(error.detail.length).toBeLessThanOrEqual(300)
  })

  test("a mapped code needs no detail, and a failed task with an unmapped code has one", async () => {
    const mapped = await make((async () =>
      respond(403, {
        error: { code: "AccountOverdueError", message: "late" },
      })) as unknown as typeof fetch)
      .submit(submitProps)
      .catch((err: unknown) => err as { detail?: string })
    expect(mapped.detail).toBeUndefined()
    const polled = await make((async () =>
      respond(200, {
        error: { code: "InternalServiceError", message: "boom" },
        status: "failed",
      })) as unknown as typeof fetch).poll({ signal, taskId: "t" })
    expect(polled).toMatchObject({
      detail: "InternalServiceError: boom",
      status: "failed",
    })
  })

  test("sends the resolution and the watermark that were asked, never its own", async () => {
    const fetchMock = vi.fn(async () => respond(200, { id: "cgt-3" }))
    await make(fetchMock as unknown as typeof fetch).submit({
      ...submitProps,
      resolution: "1080p",
      watermark: true,
    })
    const body = JSON.parse(
      String(
        (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body,
      ),
    )
    expect(body).toMatchObject({ resolution: "1080p", watermark: true })
  })

  test("execution_expires_after is the app's own give-up time (60 minutes), inside the documented range", () => {
    expect(EXECUTION_EXPIRES_AFTER_SECONDS).toBe(AI_VIDEO_TIMEOUT_MS / 1000)
    expect(EXECUTION_EXPIRES_AFTER_SECONDS).toBeGreaterThanOrEqual(3600)
    expect(EXECUTION_EXPIRES_AFTER_SECONDS).toBeLessThanOrEqual(259_200)
  })

  test("a resolution the model does not make is refused before any network call", async () => {
    const fetchMock = vi.fn()
    await expect(
      make(
        fetchMock as unknown as typeof fetch,
        "dreamina-seedance-2-5-flash-261115",
      ).submit({ ...submitProps, resolution: "1080p" }),
    ).rejects.toMatchObject({ code: "videoOptionUnsupported" })
    await expect(
      make(fetchMock as unknown as typeof fetch).submit({
        ...submitProps,
        resolution: "8k",
      }),
    ).rejects.toMatchObject({ code: "videoOptionUnsupported" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("a data URL start image is sent as the first frame untouched", async () => {
    const fetchMock = vi.fn(async () => respond(200, { id: "cgt-4" }))
    const url = "data:image/png;base64,AAAA"
    await make(fetchMock as unknown as typeof fetch).submit({
      ...submitProps,
      imageUrl: url,
    })
    const body = JSON.parse(
      String(
        (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body,
      ),
    )
    expect(body.content[1].image_url.url).toBe(url)
  })

  test.each([
    ["AccountOverdueError", 403, "videoAccountOverdue"],
    ["InvalidAccountStatus", 401, "videoAccountOverdue"],
    ["OperationDenied.ServiceOverdue", 403, "videoAccountOverdue"],
    ["OperationDenied.ServiceNotOpen", 403, "videoModelNotOpen"],
    ["ModelNotOpen", 404, "videoModelNotOpen"],
    ["SetLimitExceeded", 429, "videoQuotaExceeded"],
    ["QuotaExceeded", 429, "videoQuotaExceeded"],
    ["ServerOverloaded", 429, "rateLimited"],
    ["RateLimitExceeded.EndpointRPMExceeded", 429, "rateLimited"],
    [
      "InputImageSensitiveContentDetected.PrivacyInformation",
      400,
      "videoRealFaceRejected",
    ],
    ["InputTextSensitiveContentDetected", 400, "videoContentRejected"],
    [
      "InputImageSensitiveContentDetected.PolicyViolation",
      400,
      "videoContentRejected",
    ],
    ["AuthenticationError", 401, "integrationUnavailable"],
    ["InvalidParameter", 400, "videoRejected"],
  ])("submit: error.code %s (HTTP %s) is %s", async (code, status, expected) => {
    await expect(
      make((async () =>
        respond(status, {
          error: { code },
        })) as unknown as typeof fetch).submit(submitProps),
    ).rejects.toMatchObject({ code: expected })
  })

  test("with a start image the ratio is adaptive whatever was asked", async () => {
    const fetchMock = vi.fn(async () => respond(200, { id: "cgt-2" }))
    await make(fetchMock as unknown as typeof fetch).submit({
      ...submitProps,
      aspect: "16:9",
      imageUrl: "https://cdn.example.test/p.png",
    })
    const body = JSON.parse(
      String(
        (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body,
      ),
    )
    expect(body.ratio).toBe("adaptive")
    expect(body.content[1]).toEqual({
      image_url: { url: "https://cdn.example.test/p.png" },
      role: "first_frame",
      type: "image_url",
    })
  })

  test("20 seconds on a 2.0 model is refused before any network call", async () => {
    const fetchMock = vi.fn()
    await expect(
      make(fetchMock as unknown as typeof fetch).submit({
        ...submitProps,
        seconds: 20,
      }),
    ).rejects.toMatchObject({ code: "videoOptionUnsupported" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("an unknown model and a ratio the model lacks are refused", async () => {
    const fetchMock = vi.fn()
    await expect(
      make(fetchMock as unknown as typeof fetch, "nope").submit(submitProps),
    ).rejects.toMatchObject({ code: "videoOptionUnsupported" })
    await expect(
      make(fetchMock as unknown as typeof fetch).submit({
        ...submitProps,
        aspect: "5:7",
      }),
    ).rejects.toMatchObject({ code: "videoOptionUnsupported" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("401 is integrationUnavailable and 429 is rateLimited (not charged)", async () => {
    await expect(
      make((async () => respond(401)) as unknown as typeof fetch).submit(
        submitProps,
      ),
    ).rejects.toMatchObject({ code: "integrationUnavailable" })
    await expect(
      make((async () => respond(429)) as unknown as typeof fetch).submit(
        submitProps,
      ),
    ).rejects.toMatchObject({ code: "rateLimited" })
  })

  test("a 404 on submit is its own code (the model is not activated), not a refusal of the request", async () => {
    await expect(
      make((() =>
        Promise.resolve(
          respond(404, { error: { code: "ModelNotOpen" } }),
        )) as unknown as typeof fetch).submit(submitProps),
    ).rejects.toMatchObject({ code: "videoModelNotOpen" })
  })

  test("another 4xx is a definite refusal", async () => {
    await expect(
      make((async () =>
        respond(400, {
          error: { message: "bad" },
        })) as unknown as typeof fetch).submit(submitProps),
    ).rejects.toMatchObject({ code: "videoRejected" })
  })

  test("a lost response (network error, 5xx, unreadable body) is resultUnknown", async () => {
    await expect(
      make((() =>
        Promise.reject(
          new Error("socket hang up"),
        )) as unknown as typeof fetch).submit(submitProps),
    ).rejects.toMatchObject({ code: "resultUnknown" })
    await expect(
      make((async () => respond(502)) as unknown as typeof fetch).submit(
        submitProps,
      ),
    ).rejects.toMatchObject({ code: "resultUnknown" })
    await expect(
      make((async () =>
        respond(200, { nope: true })) as unknown as typeof fetch).submit(
        submitProps,
      ),
    ).rejects.toMatchObject({ code: "resultUnknown" })
  })
})

describe("seedance poll", () => {
  const pollOf = async (status: number, body: unknown) =>
    await make((async () =>
      respond(status, body)) as unknown as typeof fetch).poll({
      signal,
      taskId: "cgt-1",
    })

  test("queued and running are pending", async () => {
    await expect(pollOf(200, { status: "queued" })).resolves.toEqual({
      status: "pending",
    })
    await expect(pollOf(200, { status: "running" })).resolves.toEqual({
      status: "pending",
    })
  })

  test("succeeded with the documented example gives the video url", async () => {
    await expect(
      pollOf(200, {
        content: { video_url: "https://ark-content.example.test/v.mp4" },
        created_at: 1_765_510_475,
        id: "cgt-2025",
        model: MODEL,
        status: "succeeded",
        updated_at: 1_765_510_559,
        usage: { completion_tokens: 246_840, total_tokens: 246_840 },
      }),
    ).resolves.toEqual({
      status: "done",
      videoUrl: "https://ark-content.example.test/v.mp4",
    })
  })

  test("expired (not done within execution_expires_after) ends the job as videoTimeout, like the app's own wait", async () => {
    expect(await pollOf(200, { status: "expired" })).toEqual({
      errorCode: "videoTimeout",
      reason: "expired",
      status: "failed",
    })
  })

  test("failed, expired, cancelled and unknown statuses are failed", async () => {
    for (const status of ["failed", "expired", "cancelled", "weird"]) {
      expect(await pollOf(200, { status })).toMatchObject({ status: "failed" })
    }
    expect(
      await pollOf(200, {
        error: { code: "X", message: "m" },
        status: "failed",
      }),
    ).toEqual({ detail: "X: m", reason: "X", status: "failed" })
  })

  test("a failed task without a code logs the redacted detail as its reason, never the raw message", async () => {
    const result = await pollOf(200, {
      error: { message: "bad prompt, Bearer abcdef0123456789" },
      status: "failed",
    })
    expect(result).toMatchObject({ status: "failed" })
    const { reason } = result as { reason: string }
    expect(reason).toContain("bad prompt")
    expect(reason).not.toContain("abcdef0123456789")
  })

  test("succeeded without a url is failed", async () => {
    expect(await pollOf(200, { status: "succeeded" })).toMatchObject({
      status: "failed",
    })
  })

  test.each([
    ["AccountOverdueError", 403, "videoAccountOverdue"],
    ["InvalidAccountStatus", 401, "videoAccountOverdue"],
    ["OperationDenied.ServiceOverdue", 403, "videoAccountOverdue"],
    ["OperationDenied.ServiceNotOpen", 403, "videoModelNotOpen"],
    ["ModelNotOpen", 404, "videoModelNotOpen"],
    ["SetLimitExceeded", 429, "videoQuotaExceeded"],
    ["QuotaExceeded", 429, "videoQuotaExceeded"],
  ])("poll: error.code %s (HTTP %s) ends the job as %s at once", async (code, status, errorCode) => {
    expect(await pollOf(status, { error: { code } })).toEqual({
      errorCode,
      reason: code,
      status: "failed",
    })
  })

  test("poll: a request timeout (408) or too early (425) keeps waiting", async () => {
    expect(await pollOf(408, {})).toEqual({ status: "pending" })
    expect(await pollOf(425, {})).toEqual({ status: "pending" })
  })

  test("poll: a 429 ServerOverloaded keeps waiting, a 401/403 that is not an auth code does not wait 10 minutes", async () => {
    expect(await pollOf(429, { error: { code: "ServerOverloaded" } })).toEqual({
      status: "pending",
    })
    expect(
      await pollOf(401, { error: { code: "AuthenticationError" } }),
    ).toEqual({ status: "pending", unauthorized: true })
    expect(await pollOf(403, { error: { code: "AccessDenied" } })).toEqual({
      detail: "AccessDenied",
      reason: "AccessDenied",
      status: "failed",
    })
  })

  test("a task that failed with a content code carries its error code", async () => {
    expect(
      await pollOf(200, {
        error: {
          code: "InputImageSensitiveContentDetected.PrivacyInformation",
        },
        status: "failed",
      }),
    ).toMatchObject({ errorCode: "videoRealFaceRejected", status: "failed" })
    expect(
      await pollOf(200, {
        error: { code: "OutputVideoSensitiveContentDetected" },
        status: "failed",
      }),
    ).toMatchObject({ errorCode: "videoContentRejected" })
  })

  test("429, 5xx and a network error are pending; a rejected key is pending but says so", async () => {
    expect(await pollOf(429, {})).toEqual({ status: "pending" })
    expect(await pollOf(503, {})).toEqual({ status: "pending" })
    await expect(
      make((() =>
        Promise.reject(
          new Error("ECONNRESET"),
        )) as unknown as typeof fetch).poll({ signal, taskId: "x" }),
    ).resolves.toEqual({ status: "pending" })
    expect(await pollOf(401, {})).toEqual({
      status: "pending",
      unauthorized: true,
    })
    expect(await pollOf(403, {})).toEqual({
      status: "pending",
      unauthorized: true,
    })
  })
})

test("the capability table has the five documented models", () => {
  expect(Object.keys(SEEDANCE_MODEL_CAPABILITIES).sort()).toEqual([
    "dreamina-seedance-2-0-260128",
    "dreamina-seedance-2-0-fast-260128",
    "dreamina-seedance-2-0-mini-260615",
    "dreamina-seedance-2-5-260628",
    "dreamina-seedance-2-5-flash-261115",
  ])
})

describe("seedance cancel", () => {
  test("sends DELETE for the task and throws when the provider refuses", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(respond(200)))
    await make(fetchMock as unknown as typeof fetch).cancel({
      signal,
      taskId: "cgt-1",
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ]
    expect(url).toBe(`${BASE}/contents/generations/tasks/cgt-1`)
    expect(init.method).toBe("DELETE")

    await expect(
      make((() =>
        Promise.resolve(respond(409))) as unknown as typeof fetch).cancel({
        signal,
        taskId: "cgt-1",
      }),
    ).rejects.toThrow("409")
  })
})

test("no model accepts a real person's face (the docs say so for 2.5 and 2.0)", () => {
  for (const capability of Object.values(SEEDANCE_MODEL_CAPABILITIES)) {
    expect(capability.acceptsRealFaces).toBe(false)
  }
})
