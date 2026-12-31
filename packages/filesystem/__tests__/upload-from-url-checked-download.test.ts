import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  pinnedGet: vi.fn(),
  putObject: vi.fn(async () => undefined),
}))

vi.mock("../src/lib/uploader", () => ({
  uploader: { putObject: mocks.putObject },
}))
vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
}))
vi.mock("@chatbotx.io/utils/net/ssrf-guard", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/net/ssrf-guard")
  >()),
  checkSsrfSafety: (url: string) => mocks.check(url),
}))
vi.mock("@chatbotx.io/utils/net/pinned-fetch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/net/pinned-fetch")
  >()),
  pinnedGet: mocks.pinnedGet,
}))

const { checkSsrfSafety } = await vi.importActual<
  typeof import("@chatbotx.io/utils/net/ssrf-guard")
>("@chatbotx.io/utils/net/ssrf-guard")
const { uploadFileFromUrl, UploadValidationError } = await import(
  "../src/lib/upload"
)

const PUBLIC_IP = "93.184.216.34"
const originalFetch = globalThis.fetch
const fetchMock = vi.fn()

/** A response whose body records whether it was cancelled. */
const trackedResponse = (
  init: { status?: number; headers?: Record<string, string> } = {},
  chunk = new TextEncoder().encode("hello"),
) => {
  const cancelled = vi.fn()
  const body = new ReadableStream<Uint8Array>({
    cancel: cancelled,
    pull(controller) {
      controller.enqueue(chunk)
      controller.close()
    },
  })
  return {
    cancelled,
    response: new Response(body, {
      headers: init.headers ?? { "content-type": "text/plain" },
      status: init.status ?? 200,
    }),
  }
}
const redirect = (location: string) =>
  new Response(null, { headers: { location }, status: 302 })

const upload = (url: string, ...rest: unknown[]) =>
  (
    uploadFileFromUrl as (
      ...args: unknown[]
    ) => ReturnType<typeof uploadFileFromUrl>
  )(url, "path/to/file", "private", ...rest)

const failureOf = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    return error as InstanceType<typeof UploadValidationError>
  }
  throw new Error("expected a failure")
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_BUILDER_URL", "http://localhost:3123")
  vi.stubEnv("NEXT_PUBLIC_STORAGE_URL", undefined)
  vi.stubEnv("S3_ENDPOINT", undefined)
  vi.stubEnv("FORCE_PUBLIC_HTTPS", undefined)
  mocks.check.mockReset()
  mocks.check.mockImplementation(async (url: string) =>
    new URL(url).hostname.endsWith(".example")
      ? { unsafe: false, resolvedIps: [PUBLIC_IP] }
      : await checkSsrfSafety(url),
  )
  mocks.pinnedGet.mockReset()
  mocks.putObject.mockClear()
  fetchMock.mockReset()
  globalThis.fetch = fetchMock as unknown as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.unstubAllEnvs()
})

describe("uploadFileFromUrl without validateUrl: checked download", () => {
  test.each([
    "http://127.0.0.1/a.png",
    "http://10.0.0.5/a.png",
    "http://169.254.169.254/latest",
    "http://[::1]/a.png",
    "http://localhost:9999/a.png",
  ])("refuses %s without a request", async (url) => {
    const error = await failureOf(upload(url))

    expect(error).toBeInstanceOf(UploadValidationError)
    expect(error.reason).toBe("downloadFailed")
    expect(error.message).not.toContain(url)
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.putObject).not.toHaveBeenCalled()
  })

  test("refuses a redirect to a private address and keeps it out of the message", async () => {
    const target = "http://169.254.169.254/latest?token=secret-value"
    mocks.pinnedGet.mockResolvedValueOnce(redirect(target))

    const error = await failureOf(upload("https://files.example/a.png"))

    expect(error.reason).toBe("downloadFailed")
    expect(error.message).not.toContain("secret-value")
    expect(error.message).not.toContain("169.254")
    expect(mocks.putObject).not.toHaveBeenCalled()
  })

  test("downloads a public file on a pinned connection with the node user agent", async () => {
    mocks.pinnedGet.mockResolvedValueOnce(trackedResponse().response)

    const result = await upload("https://files.example/a.txt")

    expect(result.size).toBe(5)
    expect(mocks.pinnedGet).toHaveBeenCalledWith(
      expect.objectContaining({
        address: PUBLIC_IP,
        headers: { "User-Agent": "node" },
        url: "https://files.example/a.txt",
      }),
    )
  })

  test("follows a redirect to another public file and names it by the original url", async () => {
    mocks.pinnedGet
      .mockResolvedValueOnce(redirect("https://cdn.example/other-name.txt"))
      .mockResolvedValueOnce(trackedResponse().response)

    const result = await upload("https://files.example/original-name.txt")

    expect(result.name).toBe("original-name.txt")
  })

  test("stores an own-storage file on localhost without a lookup", async () => {
    fetchMock.mockResolvedValueOnce(trackedResponse().response)

    const result = await upload("http://localhost:3123/storage/ws/a.txt")

    expect(result.size).toBe(5)
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
    expect(mocks.check).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:3123/storage/ws/a.txt",
      expect.objectContaining({ redirect: "manual" }),
    )
  })

  test("checks a redirect that leaves own storage for a private address", async () => {
    fetchMock.mockResolvedValueOnce(redirect("http://127.0.0.1:6379/"))

    const error = await failureOf(
      upload("http://localhost:3123/storage/ws/a.txt"),
    )

    expect(error.reason).toBe("downloadFailed")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test("does not trust a lookalike path of own storage", async () => {
    const error = await failureOf(
      upload("http://localhost:3123/storage-other/a.txt"),
    )

    expect(error.reason).toBe("downloadFailed")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("still stores a file given inline as a data URL", async () => {
    fetchMock.mockImplementation(originalFetch)

    const uploaded = await upload("data:text/plain;base64,aGVsbG8=")

    expect(uploaded).toMatchObject({ mimeType: "text/plain", size: 5 })
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
  })

  test("tags too many redirects", async () => {
    mocks.pinnedGet.mockImplementation(async () =>
      redirect("https://files.example/next"),
    )

    const error = await failureOf(upload("https://files.example/a"))

    expect(error.reason).toBe("tooManyRedirects")
    expect(mocks.pinnedGet).toHaveBeenCalledTimes(21)
  })

  test("tags a redirect without a Location", async () => {
    mocks.pinnedGet.mockResolvedValueOnce(new Response(null, { status: 302 }))

    const error = await failureOf(upload("https://files.example/a"))

    expect(error.reason).toBe("invalidRedirect")
  })

  test("attaches the network error as the cause", async () => {
    const networkError = new TypeError("fetch failed")
    mocks.pinnedGet.mockRejectedValueOnce(networkError)

    const error = await failureOf(upload("https://files.example/a"))

    expect(error.reason).toBe("downloadFailed")
    expect(error.cause).toBe(networkError)
    expect(error.message).not.toContain("files.example")
  })
})

describe("uploadFileFromUrl without validateUrl: body release", () => {
  test("cancels the body of a non-2xx answer", async () => {
    const { cancelled, response } = trackedResponse({ status: 404 })
    mocks.pinnedGet.mockResolvedValueOnce(response)

    const error = await failureOf(upload("https://files.example/a"))

    expect(error.reason).toBe("downloadFailed")
    expect(error.message).toBe("Failed to download file: 404")
    expect(cancelled).toHaveBeenCalled()
  })

  test("cancels the body when content-length is over the cap", async () => {
    const { cancelled, response } = trackedResponse({
      headers: { "content-length": "5000", "content-type": "text/plain" },
    })
    mocks.pinnedGet.mockResolvedValueOnce(response)

    const error = await failureOf(upload("https://files.example/a", 1000))

    expect(error.reason).toBe("fileTooLarge")
    expect(cancelled).toHaveBeenCalled()
  })

  test("cancels the body when validateResponse rejects", async () => {
    const { cancelled, response } = trackedResponse()
    mocks.pinnedGet.mockResolvedValueOnce(response)

    const error = await failureOf(
      upload("https://files.example/a", 1000, undefined, undefined, () => {
        throw new UploadValidationError("nope", "unsupportedFileType")
      }),
    )

    expect(error.reason).toBe("unsupportedFileType")
    expect(cancelled).toHaveBeenCalled()
  })
})

describe("uploadFileFromUrl without validateUrl: deadline", () => {
  test("bounds the download by a default deadline that does not reach the upload", async () => {
    mocks.pinnedGet.mockResolvedValueOnce(trackedResponse().response)

    await upload("https://files.example/a.txt")

    const downloadSignal = mocks.pinnedGet.mock.calls[0]?.[0].signal
    expect(downloadSignal).toBeInstanceOf(AbortSignal)
    expect(mocks.putObject).toHaveBeenCalledWith(
      "path/to/file",
      expect.anything(),
      expect.anything(),
      undefined,
    )
  })

  test("bounds both the download and the upload by the caller's signal", async () => {
    const controller = new AbortController()
    mocks.pinnedGet.mockResolvedValueOnce(trackedResponse().response)

    await upload(
      "https://files.example/a.txt",
      undefined,
      undefined,
      controller.signal,
    )

    expect(mocks.pinnedGet.mock.calls[0]?.[0].signal).toBe(controller.signal)
    expect(mocks.putObject).toHaveBeenCalledWith(
      "path/to/file",
      expect.anything(),
      expect.anything(),
      controller.signal,
    )
  })

  test("reports an aborted download as a failed download", async () => {
    const controller = new AbortController()
    controller.abort()
    mocks.pinnedGet.mockRejectedValueOnce(new Error("aborted"))

    const error = await failureOf(
      upload(
        "https://files.example/a.txt",
        undefined,
        undefined,
        controller.signal,
      ),
    )

    expect(error.reason).toBe("downloadFailed")
  })
})
