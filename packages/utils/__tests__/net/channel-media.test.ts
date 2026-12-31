import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  pinnedGet: vi.fn(),
}))

vi.mock("../../src/net/ssrf-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/net/ssrf-guard")>()),
  checkSsrfSafety: (url: string) => mocks.check(url),
}))
vi.mock("../../src/net/pinned-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/net/pinned-fetch")>()),
  pinnedGet: mocks.pinnedGet,
}))

const { checkSsrfSafety } = await vi.importActual<
  typeof import("../../src/net/ssrf-guard")
>("../../src/net/ssrf-guard")
const { downloadOutgoingFile, readChannelMediaBytes, requestProviderMedia } =
  await import("../../src/net/channel-media")

const SIZE_LIMIT_MESSAGE = /exceeds size limit/
const PUBLIC_IP = "93.184.216.34"
const TOKEN = "page-token"
const HOSTS = ["cdn.example"] as const
const fail = (failure: string, cause?: unknown) =>
  new Error(`failed: ${failure}`, { cause })

const originalFetch = globalThis.fetch
const fetchMock = vi.fn()
const ok = (body = "body", init: ResponseInit = {}) =>
  new Response(body, { status: 200, ...init })
const redirect = (location: string) =>
  new Response(null, { headers: { location }, status: 302 })

const savedEnv = { ...process.env }

beforeEach(() => {
  mocks.check.mockReset()
  mocks.check.mockImplementation(async (url: string) =>
    new URL(url).hostname.endsWith(".example")
      ? { unsafe: false, resolvedIps: [PUBLIC_IP] }
      : await checkSsrfSafety(url),
  )
  mocks.pinnedGet.mockReset()
  mocks.pinnedGet.mockImplementation(async () => ok())
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => ok())
  globalThis.fetch = fetchMock as unknown as typeof fetch
  process.env.NEXT_PUBLIC_BUILDER_URL = "https://app.example"
})

afterEach(() => {
  globalThis.fetch = originalFetch
  process.env = { ...savedEnv }
})

const provider = (url: string, extra: Record<string, unknown> = {}) =>
  requestProviderMedia({
    accessToken: TOKEN,
    fail,
    hosts: HOSTS,
    url,
    ...extra,
  })

describe("requestProviderMedia", () => {
  test("sends the token to a provider host without an address lookup", async () => {
    await provider("https://cdn.example/a.jpg")

    expect(mocks.check).not.toHaveBeenCalled()
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      "User-Agent": "node",
    })
  })

  test("downloads another public host without the token", async () => {
    await provider("https://files.example/a.jpg")

    expect(mocks.pinnedGet.mock.calls[0]?.[0].headers).toEqual({
      "User-Agent": "node",
    })
  })

  test("does not send the token after a redirect to another host", async () => {
    fetchMock.mockResolvedValueOnce(redirect("https://files.example/b.jpg"))

    await provider("https://cdn.example/a.jpg")

    expect(mocks.pinnedGet.mock.calls[0]?.[0].headers).not.toHaveProperty(
      "Authorization",
    )
  })

  test("sends no token when none is given", async () => {
    await provider("https://cdn.example/a.jpg", { accessToken: undefined })

    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({
      "User-Agent": "node",
    })
  })

  test("sends the user agent the caller asks for", async () => {
    await provider("https://cdn.example/a.jpg", { userAgent: "ChatbotX/1.0" })

    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      "User-Agent": "ChatbotX/1.0",
    })
  })

  test.each([
    "http://127.0.0.1/a",
    "http://10.0.0.1/a",
    "http://169.254.169.254/a",
    "http://[::1]/a",
  ])("refuses %s", async (url) => {
    await expect(provider(url)).rejects.toThrow("failed: blocked")
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
  })

  test("refuses a redirect from a provider host to a private address", async () => {
    fetchMock.mockResolvedValueOnce(redirect("http://127.0.0.1/secret"))

    await expect(provider("https://cdn.example/a.jpg")).rejects.toThrow(
      "failed: blocked",
    )
  })

  test("passes a timeout signal to the request", async () => {
    await provider("https://cdn.example/a.jpg", { timeoutMs: 5000 })

    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)
  })
})

describe("downloadOutgoingFile", () => {
  const download = (url: string) => downloadOutgoingFile({ fail, url })

  test("downloads a file from own storage without an address lookup", async () => {
    fetchMock.mockResolvedValueOnce(
      ok("abc", { headers: { "content-type": "image/png" } }),
    )

    const file = await download("https://app.example/storage/a/b.png")

    expect(file).toEqual({
      bytes: new TextEncoder().encode("abc").buffer,
      contentType: "image/png",
      ok: true,
    })
    expect(mocks.check).not.toHaveBeenCalled()
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({
      "User-Agent": "node",
    })
  })

  test("downloads a public file elsewhere through the checked path", async () => {
    const file = await download("https://files.example/a.png")

    expect(file.ok).toBe(true)
    expect(mocks.pinnedGet).toHaveBeenCalledWith(
      expect.objectContaining({ address: PUBLIC_IP }),
    )
  })

  test.each([
    "http://127.0.0.1/a.png",
    "http://localhost:3123/other/a.png",
    "http://10.1.2.3/a.png",
    "http://169.254.169.254/latest",
  ])("refuses %s", async (url) => {
    await expect(download(url)).rejects.toThrow("failed: blocked")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("refuses a redirect from own storage to a private address", async () => {
    fetchMock.mockResolvedValueOnce(redirect("http://127.0.0.1/secret"))

    await expect(
      download("https://app.example/storage/a/b.png"),
    ).rejects.toThrow("failed: blocked")
  })

  test("reports the status and cancels the body of a failed answer", async () => {
    const cancel = vi.fn()
    fetchMock.mockResolvedValueOnce(
      new Response(new ReadableStream({ cancel }), { status: 404 }),
    )

    const file = await download("https://app.example/storage/a/b.png")

    expect(file).toEqual({ ok: false, status: 404 })
    expect(cancel).toHaveBeenCalled()
  })

  test("gives an empty body as no bytes", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }))

    const file = await download("https://app.example/storage/a/b.png")

    expect(file).toMatchObject({ bytes: new ArrayBuffer(0), ok: true })
  })
})

describe("readChannelMediaBytes", () => {
  test("reads at most the channel cap by default", async () => {
    const oversized = new Response("x", {
      headers: { "content-length": String(100 * 1024 * 1024 + 1) },
    })

    await expect(readChannelMediaBytes(oversized)).rejects.toThrow(
      SIZE_LIMIT_MESSAGE,
    )
  })
})
