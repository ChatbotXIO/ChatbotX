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
const { guardedGet, registerBackupResolver } = await import(
  "../../src/net/guarded-get"
)

const LOOKUP_MESSAGE = /lookup/i

class TestFailure extends Error {
  failure: string
  failureCause: unknown

  constructor(failure: string, failureCause?: unknown) {
    super(failure)
    this.failure = failure
    this.failureCause = failureCause
  }
}
const fail = (failure: string, cause?: unknown) =>
  new TestFailure(failure, cause)

const PUBLIC_IP = "93.184.216.34"
const OTHER_PUBLIC_IP = "93.184.216.35"
const originalFetch = globalThis.fetch
const fetchMock = vi.fn()

const redirect = (location: string) =>
  new Response(null, { headers: { location }, status: 302 })
const ok = () => new Response("body", { status: 200 })
const connectRefused = () =>
  Object.assign(new TypeError("fetch failed"), {
    cause: { code: "ECONNREFUSED" },
  })

const get = (start: string, extra: Record<string, unknown> = {}) =>
  guardedGet({
    fail,
    headers: {},
    maxRedirects: 5,
    signal: new AbortController().signal,
    start,
    ...extra,
  })

const failureOf = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    return error as TestFailure
  }
  throw new Error("expected a failure")
}

beforeEach(() => {
  mocks.check.mockReset()
  mocks.check.mockImplementation(async (url: string) => {
    const host = new URL(url).hostname
    return host.endsWith(".example")
      ? { unsafe: false, resolvedIps: [PUBLIC_IP] }
      : await checkSsrfSafety(url)
  })
  mocks.pinnedGet.mockReset()
  mocks.pinnedGet.mockImplementation(async () => ok())
  fetchMock.mockReset()
  globalThis.fetch = fetchMock as unknown as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("guardedGet address checks", () => {
  test.each([
    "http://127.0.0.1/a",
    "http://localhost/a",
    "http://10.1.2.3/a",
    "http://192.168.0.10/a",
    "http://169.254.169.254/latest",
    "http://[::1]/a",
    "http://[fd00::1]/a",
    "http://[fe80::1]/a",
    "http://[::ffff:127.0.0.1]/a",
  ])("refuses %s without a request", async (start) => {
    const error = await failureOf(get(start))

    expect(error.failure).toBe("blocked")
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("refuses a redirect to a private address", async () => {
    mocks.pinnedGet.mockResolvedValueOnce(
      redirect("http://169.254.169.254/latest"),
    )

    const error = await failureOf(get("https://files.example/a"))

    expect(error.failure).toBe("blocked")
    expect(mocks.pinnedGet).toHaveBeenCalledTimes(1)
  })

  test("pins the request to the vetted address", async () => {
    await get("https://files.example/a")

    expect(mocks.pinnedGet).toHaveBeenCalledWith(
      expect.objectContaining({
        address: PUBLIC_IP,
        url: "https://files.example/a",
      }),
    )
  })

  test("gives the lookup failure as the cause when DNS could not answer", async () => {
    mocks.check.mockResolvedValue({ unsafe: true, reason: "lookupFailed" })

    const error = await failureOf(get("https://unanswered.example/a"))

    expect(error.failure).toBe("unreachable")
    expect(error.failureCause).toBeInstanceOf(Error)
    expect((error.failureCause as Error).message).toMatch(LOOKUP_MESSAGE)
  })

  test("gives no cause when the address itself is refused", async () => {
    const error = await failureOf(get("http://127.0.0.1/a"))

    expect(error.failureCause).toBeUndefined()
  })

  test("gives the network error as the cause of an unreachable host", async () => {
    const networkError = new TypeError("fetch failed")
    mocks.pinnedGet.mockRejectedValue(networkError)

    const error = await failureOf(get("https://files.example/a"))

    expect(error.failure).toBe("unreachable")
    expect(error.failureCause).toBe(networkError)
  })
})

describe("guardedGet address fallback", () => {
  test("tries the second address after a refused connection", async () => {
    mocks.check.mockResolvedValue({
      unsafe: false,
      resolvedIps: [PUBLIC_IP, OTHER_PUBLIC_IP],
    })
    mocks.pinnedGet.mockRejectedValueOnce(connectRefused())

    const { response } = await get("https://two-addresses.example/a")

    expect(response.status).toBe(200)
    expect(mocks.pinnedGet.mock.calls.map(([input]) => input.address)).toEqual([
      PUBLIC_IP,
      OTHER_PUBLIC_IP,
    ])
  })

  test("does not try another address after a failure past the connect phase", async () => {
    mocks.check.mockResolvedValue({
      unsafe: false,
      resolvedIps: [PUBLIC_IP, OTHER_PUBLIC_IP],
    })
    mocks.pinnedGet.mockRejectedValue(
      Object.assign(new TypeError("fetch failed"), {
        cause: { code: "UND_ERR_SOCKET" },
      }),
    )

    const error = await failureOf(get("https://late-failure.example/a"))

    expect(error.failure).toBe("unreachable")
    expect(mocks.pinnedGet).toHaveBeenCalledTimes(1)
  })

  test("tries at most four addresses", async () => {
    mocks.check.mockResolvedValue({
      unsafe: false,
      resolvedIps: [
        "93.184.216.1",
        "93.184.216.2",
        "93.184.216.3",
        "93.184.216.4",
        "93.184.216.5",
      ],
    })
    mocks.pinnedGet.mockRejectedValue(connectRefused())

    await failureOf(get("https://five-addresses.example/a"))

    expect(mocks.pinnedGet).toHaveBeenCalledTimes(4)
  })
})

describe("guardedGet trusted hosts", () => {
  const isTrusted = (url: string) => new URL(url).hostname === "cdn.example"

  test("requests a trusted host directly, without a lookup", async () => {
    fetchMock.mockResolvedValueOnce(ok())

    const { response } = await get("https://cdn.example/a", { isTrusted })

    expect(response.status).toBe(200)
    expect(mocks.check).not.toHaveBeenCalled()
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledWith(
      "https://cdn.example/a",
      expect.objectContaining({ redirect: "manual" }),
    )
  })

  test("passes the caller's signal to a trusted request", async () => {
    const controller = new AbortController()
    fetchMock.mockResolvedValueOnce(ok())

    await get("https://cdn.example/a", { isTrusted, signal: controller.signal })

    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal)
  })

  test("checks a redirect from a trusted host to a private address", async () => {
    fetchMock.mockResolvedValueOnce(redirect("http://127.0.0.1/secret"))

    const error = await failureOf(get("https://cdn.example/a", { isTrusted }))

    expect(error.failure).toBe("blocked")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
  })

  test("checks and pins a redirect from a trusted host to another host", async () => {
    fetchMock.mockResolvedValueOnce(redirect("https://files.example/b"))

    await get("https://cdn.example/a", { isTrusted })

    expect(mocks.pinnedGet).toHaveBeenCalledWith(
      expect.objectContaining({ address: PUBLIC_IP }),
    )
  })

  test("gives the network error as the cause of an unreachable trusted host", async () => {
    const networkError = new TypeError("fetch failed")
    fetchMock.mockRejectedValueOnce(networkError)

    const error = await failureOf(get("https://cdn.example/a", { isTrusted }))

    expect(error.failure).toBe("unreachable")
    expect(error.failureCause).toBe(networkError)
  })

  test("reports a timeout when the signal aborted", async () => {
    const controller = new AbortController()
    controller.abort()
    fetchMock.mockRejectedValueOnce(new Error("aborted"))

    const error = await failureOf(
      get("https://cdn.example/a", { isTrusted, signal: controller.signal }),
    )

    expect(error.failure).toBe("timeout")
  })
})

describe("guardedGet backup resolver", () => {
  const backup = vi.fn()

  beforeEach(() => {
    backup.mockReset()
    registerBackupResolver(backup)
    mocks.check.mockResolvedValue({ unsafe: true, reason: "lookupFailed" })
  })

  afterEach(() => {
    registerBackupResolver(null)
  })

  test("requests the server's own answer when the DNS service cannot answer", async () => {
    backup.mockResolvedValue([PUBLIC_IP])

    const { response } = await get("https://backup.example:8443/a")

    expect(response.status).toBe(200)
    expect(backup).toHaveBeenCalledWith("backup.example")
    expect(mocks.pinnedGet.mock.calls[0]?.[0].address).toBe(PUBLIC_IP)
  })

  test.each([
    ["blocked", "a private address", async () => ["10.0.0.5"]],
    ["blocked", "one private address", async () => [PUBLIC_IP, "127.0.0.1"]],
    ["unreachable", "no address", async () => []],
    [
      "unreachable",
      "an error",
      async () => Promise.reject(new Error("ENOTFOUND")),
    ],
  ])("fails as %s when it answers with %s", async (failure, _label, answer) => {
    backup.mockImplementation(answer)

    const error = await failureOf(get("https://backup.example/a"))

    expect(error.failure).toBe(failure)
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
  })

  test("is not asked about an address that was refused", async () => {
    mocks.check.mockResolvedValue({ unsafe: true })

    const error = await failureOf(get("https://backup.example/a"))

    expect(error.failure).toBe("blocked")
    expect(backup).not.toHaveBeenCalled()
  })
})

describe("guardedGet address reuse", () => {
  const getReusing = (start: string) => get(start, { reuseAddresses: true })

  afterEach(() => {
    vi.useRealTimers()
  })

  test("checks a host once a minute, each port on its own", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    await getReusing("https://reused.example/a")
    await getReusing("https://reused.example/b")
    expect(mocks.check).toHaveBeenCalledTimes(1)
    expect(mocks.pinnedGet.mock.calls[1]?.[0].address).toBe(PUBLIC_IP)

    await getReusing("https://reused.example:8443/a")
    expect(mocks.check).toHaveBeenCalledTimes(2)

    vi.setSystemTime(Date.now() + 61_000)
    await getReusing("https://reused.example/a")
    expect(mocks.check).toHaveBeenCalledTimes(3)
  })

  test("asks again after a failed request", async () => {
    await getReusing("https://moved.example/a")
    mocks.pinnedGet.mockRejectedValueOnce(connectRefused())
    await failureOf(getReusing("https://moved.example/a"))

    await getReusing("https://moved.example/a")

    expect(mocks.check).toHaveBeenCalledTimes(2)
  })

  test("never remembers a refused or unanswered host", async () => {
    mocks.check.mockResolvedValueOnce({ unsafe: true })
    await failureOf(getReusing("https://refused.example/a"))

    await getReusing("https://refused.example/a")

    expect(mocks.check).toHaveBeenCalledTimes(2)
  })

  test("checks every time unless reuse is asked for", async () => {
    await get("https://unshared.example/a")
    await get("https://unshared.example/a")

    expect(mocks.check).toHaveBeenCalledTimes(2)
  })
})

describe("guardedGet headers", () => {
  test("evaluates a header function on every hop, so a token stays on its host", async () => {
    const isTrusted = (url: string) => new URL(url).hostname === "cdn.example"
    const headers = (url: string): Record<string, string> =>
      new URL(url).hostname === "cdn.example"
        ? { Authorization: "Bearer token" }
        : { "User-Agent": "node" }
    fetchMock.mockResolvedValueOnce(redirect("https://files.example/b"))

    await get("https://cdn.example/a", { headers, isTrusted })

    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({
      Authorization: "Bearer token",
    })
    expect(mocks.pinnedGet.mock.calls[0]?.[0].headers).toEqual({
      "User-Agent": "node",
    })
  })

  test("sends fixed headers on every hop", async () => {
    mocks.pinnedGet.mockResolvedValueOnce(redirect("https://other.example/b"))

    await get("https://files.example/a", { headers: { "User-Agent": "node" } })

    expect(mocks.pinnedGet.mock.calls.map(([input]) => input.headers)).toEqual([
      { "User-Agent": "node" },
      { "User-Agent": "node" },
    ])
  })
})

describe("guardedGet redirects", () => {
  test("stops after the allowed number of redirects", async () => {
    mocks.pinnedGet.mockImplementation(async () =>
      redirect("https://files.example/next"),
    )

    const error = await failureOf(
      get("https://files.example/a", { maxRedirects: 2 }),
    )

    expect(error.failure).toBe("tooManyRedirects")
    expect(mocks.pinnedGet).toHaveBeenCalledTimes(3)
  })

  test("fails a redirect without a Location", async () => {
    mocks.pinnedGet.mockResolvedValueOnce(new Response(null, { status: 302 }))

    const error = await failureOf(get("https://files.example/a"))

    expect(error.failure).toBe("noLocation")
  })
})
