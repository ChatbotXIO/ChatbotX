import { describe, expect, test, vi } from "vitest"
import { createEvolinkProvider } from "../src/server/video/evolink"

const BASE = "https://evolink.example.test/v1"
const signal = new AbortController().signal
const PUBLIC_IMAGE = "https://cdn.example.test/a.jpg"

const respond = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status })
const refused = (status: number, code: string, message = "m") =>
  respond(status, { error: { code, message, type: "t" } })

const make = (response: () => Response | Promise<Response>) => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
    response(),
  )
  return {
    fetchMock,
    provider: createEvolinkProvider({
      apiKey: "key-123",
      baseUrl: BASE,
      fetch: fetchMock as unknown as typeof fetch,
      model: "seedance-2.0-mini",
    }),
  }
}
const submitProps = {
  aspect: "9:16",
  audio: true,
  imageUrl: null as string | null,
  prompt: "A cup of coffee steams.",
  referenceImageUrls: [] as string[],
  resolution: "480p",
  seconds: 5,
  signal,
  watermark: false,
}

describe("evolink submit", () => {
  test("posts the documented body and returns the task id", async () => {
    const { fetchMock, provider } = make(() =>
      respond(200, { id: "task-unified-1", status: "pending" }),
    )

    await expect(provider.submit(submitProps)).resolves.toEqual({
      taskId: "task-unified-1",
    })

    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe(`${BASE}/videos/generations`)
    expect(init?.headers).toMatchObject({ Authorization: "Bearer key-123" })
    expect(JSON.parse(String(init?.body))).toEqual({
      aspect_ratio: "9:16",
      duration: 5,
      generate_audio: true,
      model: "seedance-2.0-mini-text-to-video",
      prompt: "A cup of coffee steams.",
      quality: "480p",
    })
  })

  test.each([
    [
      { imageUrl: PUBLIC_IMAGE },
      { aspect_ratio: "adaptive", model: "seedance-2.0-mini-image-to-video" },
    ],
    [
      { referenceImageUrls: [PUBLIC_IMAGE] },
      { aspect_ratio: "9:16", model: "seedance-2.0-mini-reference-to-video" },
    ],
  ])("the model id names what the video is made from: %o", async (given, sent) => {
    const { fetchMock, provider } = make(() => respond(200, { id: "t" }))

    await provider.submit({ ...submitProps, ...given })

    expect(
      JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({ ...sent, image_urls: [PUBLIC_IMAGE] })
  })

  test("a picture only this server can open is refused before anything is sent", async () => {
    const { fetchMock, provider } = make(() => respond(200, { id: "t" }))

    await expect(
      provider.submit({
        ...submitProps,
        imageUrl: "data:image/png;base64,AAAA",
      }),
    ).rejects.toMatchObject({ code: "videoOptionUnsupported" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test.each([
    [401, "unauthorized", "integrationUnavailable"],
    [402, "insufficient_quota", "videoAccountOverdue"],
    [403, "model_access_denied", "videoModelNotOpen"],
    [403, "user_disabled", "integrationUnavailable"],
    [429, "rate_limit_exceeded", "rateLimited"],
    [400, "invalid_request", "videoRejected"],
    [500, "internal_error", "resultUnknown"],
  ])("a %i %s ends as %s", async (status, code, expected) => {
    const { provider } = make(() => refused(status, code))

    await expect(provider.submit(submitProps)).rejects.toMatchObject({
      code: expected,
    })
  })

  test("a lost request may have been charged, so it is not said to have failed", async () => {
    const { provider } = make(() => Promise.reject(new Error("reset")))

    await expect(provider.submit(submitProps)).rejects.toMatchObject({
      code: "resultUnknown",
    })
  })
})

describe("evolink poll", () => {
  const poll = (response: () => Response) =>
    make(response).provider.poll({ signal, taskId: "t 1" })

  test.each(["pending", "processing"])("%s keeps waiting", async (status) => {
    expect(await poll(() => respond(200, { status }))).toEqual({
      status: "pending",
    })
  })

  test("a completed task gives its video", async () => {
    expect(
      await poll(() =>
        respond(200, {
          results: ["https://cdn.example.test/v.mp4"],
          status: "completed",
        }),
      ),
    ).toEqual({ status: "done", videoUrl: "https://cdn.example.test/v.mp4" })
  })

  test("a failed task says why, without the key", async () => {
    expect(
      await poll(() =>
        respond(200, {
          error: { code: "content_policy_violation", message: "x" },
          status: "failed",
        }),
      ),
    ).toEqual({
      errorCode: "videoContentRejected",
      reason: "content_policy_violation",
      status: "failed",
    })
    const unnamed = await poll(() =>
      respond(200, {
        error: { code: "image_processing_error", message: "bad key-123" },
        status: "failed",
      }),
    )
    expect(unnamed).toMatchObject({ status: "failed" })
    expect(JSON.stringify(unnamed)).not.toContain("key-123")
  })

  test.each([429, 500, 502])("a %i is asked again later", async (status) => {
    expect(await poll(() => refused(status, "x"))).toEqual({
      status: "pending",
    })
  })

  test("a rejected key keeps the paid task and says so", async () => {
    expect(await poll(() => refused(401, "unauthorized"))).toEqual({
      status: "pending",
      unauthorized: true,
    })
  })
})
