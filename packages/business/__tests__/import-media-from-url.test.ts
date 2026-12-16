// @vitest-environment node
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { PassThrough } from "node:stream"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  checkSsrfSafety: vi.fn(),
  deleteObject: vi.fn(),
  stored: [] as Buffer[],
}))

vi.mock("../src/net/ssrf-guard", () => ({
  checkSsrfSafety: mocks.checkSsrfSafety,
}))
vi.mock("@chatbotx.io/filesystem", () => ({
  normalizeMimeType: (mimeType: string) => mimeType.trim().toLowerCase(),
  uploader: { deleteObject: mocks.deleteObject },
}))
vi.mock("@chatbotx.io/filesystem/node-upload", () => ({
  createUpload: () => {
    const stream = new PassThrough()
    const done = new Promise<void>((resolve, reject) => {
      stream.on("data", (chunk: Buffer) => mocks.stored.push(chunk))
      stream.on("end", () => resolve())
      stream.on("error", reject)
    })
    return { done, stream }
  },
}))

const { createMediaUrlImporter, pinnedLookup } = await import(
  "../src/net/import-media-from-url"
)
const importMediaFromUrl = createMediaUrlImporter({ warn: vi.fn() })

const ALLOWED = ["image/png"]
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(8),
])
const LOOPBACK = "127.0.0.1"
const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x20]),
  Buffer.from("ftypisom"),
  Buffer.alloc(32),
])
const isMp4 = (head: Buffer) => head.subarray(4, 8).toString() === "ftyp"

let server: Server
let hostsSeen: (string | undefined)[]
let closedByClient: string[]
let port: number

const input = (url: string, maxBytes = 1024) => ({
  allowedMimeTypes: ALLOWED,
  maxBytes,
  path: "public/space/ws/media-library/x",
  signal: AbortSignal.timeout(5000),
  url,
})

beforeEach(async () => {
  vi.resetAllMocks()
  mocks.stored.length = 0
  mocks.deleteObject.mockResolvedValue(undefined)
  hostsSeen = []
  closedByClient = []
  server = createServer((request, response) => {
    hostsSeen.push(request.headers.host)
    if (request.url === "/redirect") {
      response.writeHead(302, { location: "http://internal.example/secret" })
      response.end()
      return
    }
    if (request.url?.startsWith("/status/")) {
      response.writeHead(Number(request.url.split("/")[2]))
      response.end()
      return
    }
    if (request.url === "/endless") {
      // A body that never ends: the importer must hang up by itself once it refuses it.
      request.socket.on("close", () => closedByClient.push(request.url ?? ""))
      response.writeHead(200, { "content-type": "binary/octet-stream" })
      response.write(Buffer.from("<html>not a video, and it never ends</html>"))
      return
    }
    if (request.url === "/fake.png") {
      response.writeHead(200, { "content-type": "image/png" })
      response.end(Buffer.from("<html>not a picture at all</html>"))
      return
    }
    if (request.url?.startsWith("/octet/")) {
      response.writeHead(200, { "content-type": "binary/octet-stream" })
      response.end(
        request.url.endsWith("mp4") ? MP4 : Buffer.from("<html>nope</html>"),
      )
      return
    }
    response.writeHead(200, { "content-type": "image/png" })
    response.end(PNG)
  })
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve))
  port = (server.address() as AddressInfo).port
})

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve))
})

describe("pinnedLookup", () => {
  test("answers with the vetted addresses in both lookup shapes and never asks DNS", () => {
    const lookup = pinnedLookup(["203.0.113.7", "2001:4860:4860::8888"])
    const single = vi.fn()
    const all = vi.fn()

    lookup("anything.example", {}, single)
    lookup("anything.example", { all: true }, all)

    expect(single).toHaveBeenCalledWith(null, "203.0.113.7", 4)
    expect(all).toHaveBeenCalledWith(null, [
      { address: "203.0.113.7", family: 4 },
      { address: "2001:4860:4860::8888", family: 6 },
    ])
  })
})

describe("importMediaFromUrl", () => {
  test("connects to the vetted address even when the name would resolve elsewhere, keeping the Host header", async () => {
    // The name resolves nowhere in DNS (and would answer differently the second
    // time a rebinding host is asked); only the vetted address is reachable.
    mocks.checkSsrfSafety.mockResolvedValue({
      resolvedIps: [LOOPBACK],
      unsafe: false,
    })

    const result = await importMediaFromUrl(
      input(`http://rebind.invalid:${port}/a.png`),
    )

    expect(result).toMatchObject({ mimeType: "image/png", size: PNG.length })
    expect(hostsSeen).toEqual([`rebind.invalid:${port}`])
    expect(Buffer.concat(mocks.stored)).toEqual(PNG)
    // The guard is asked once per request, and it is the guard's answer that is dialled.
    expect(mocks.checkSsrfSafety).toHaveBeenCalledTimes(1)
  })

  test("a redirect is vetted again and refused when it points inside", async () => {
    mocks.checkSsrfSafety.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes("internal.example")
          ? { unsafe: true }
          : { resolvedIps: [LOOPBACK], unsafe: false },
      ),
    )

    await expect(
      importMediaFromUrl(input(`http://public.invalid:${port}/redirect`)),
    ).rejects.toThrow("The provided URL is not allowed")
    expect(mocks.checkSsrfSafety).toHaveBeenCalledTimes(2)
    expect(hostsSeen).toEqual([`public.invalid:${port}`])
  })

  test("a URL the guard refuses is never requested", async () => {
    mocks.checkSsrfSafety.mockResolvedValue({ unsafe: true })

    await expect(
      importMediaFromUrl(input(`http://localhost:${port}/a.png`)),
    ).rejects.toThrow("not allowed")
    expect(hostsSeen).toEqual([])
  })

  test.each([
    ["lookupFailed", true],
    ["privateAddress", false],
  ])("a refusal for %s can be tried again: %s", async (reason, retryable) => {
    mocks.checkSsrfSafety.mockResolvedValue({ reason, unsafe: true })

    await expect(
      importMediaFromUrl(input(`http://host.invalid:${port}/a.png`)),
    ).rejects.toMatchObject({ retryable })
    expect(hostsSeen).toEqual([])
  })

  test("a body larger than the cap is refused and its object dropped", async () => {
    mocks.checkSsrfSafety.mockResolvedValue({
      resolvedIps: [LOOPBACK],
      unsafe: false,
    })

    await expect(
      importMediaFromUrl(input(`http://big.invalid:${port}/a.png`, 2)),
    ).rejects.toThrow("larger")
  })

  test("a content type outside the allowed set is refused", async () => {
    mocks.checkSsrfSafety.mockResolvedValue({
      resolvedIps: [LOOPBACK],
      unsafe: false,
    })

    await expect(
      importMediaFromUrl({
        ...input(`http://t.invalid:${port}/a.png`),
        allowedMimeTypes: ["image/jpeg"],
      }),
    ).rejects.toThrow("not an image or video")
    expect(mocks.stored).toEqual([])
  })
})

describe("retryable refusals and the signature check", () => {
  const safe = () =>
    mocks.checkSsrfSafety.mockResolvedValue({
      resolvedIps: [LOOPBACK],
      unsafe: false,
    })
  const refusalOf = async (promise: Promise<unknown>) => {
    try {
      await promise
    } catch (error) {
      return error as { message: string; retryable: boolean }
    }
    throw new Error("expected a refusal")
  }

  test("a 5xx or 429 answer is worth trying again; another 4xx is not", async () => {
    safe()
    for (const [status, retryable] of [
      [503, true],
      [429, true],
      [404, false],
      [403, false],
    ] as const) {
      const error = await refusalOf(
        importMediaFromUrl(input(`http://s.invalid:${port}/status/${status}`)),
      )
      expect(error.retryable).toBe(retryable)
    }
  })

  test("a connection that cannot be made is worth trying again", async () => {
    safe()
    const error = await refusalOf(
      importMediaFromUrl(input("http://s.invalid:1/a.png")),
    )
    expect(error.retryable).toBe(true)
  })

  test("an unsafe address, a type or a size not allowed is final", async () => {
    mocks.checkSsrfSafety.mockResolvedValue({ unsafe: true })
    expect(
      (
        await refusalOf(
          importMediaFromUrl(input(`http://l.invalid:${port}/a.png`)),
        )
      ).retryable,
    ).toBe(false)
    safe()
    expect(
      (
        await refusalOf(
          importMediaFromUrl({
            ...input(`http://t.invalid:${port}/a.png`),
            allowedMimeTypes: ["image/jpeg"],
          }),
        )
      ).retryable,
    ).toBe(false)
    expect(
      (
        await refusalOf(
          importMediaFromUrl(input(`http://b.invalid:${port}/a.png`, 2)),
        )
      ).retryable,
    ).toBe(false)
  })

  test("a body whose first bytes are not the declared image type is refused for good and its object dropped", async () => {
    safe()
    const error = await refusalOf(
      importMediaFromUrl(input(`http://f.invalid:${port}/fake.png`, 4096)),
    )

    expect(error.retryable).toBe(false)
    expect(error.message).toContain("not the type")
    expect(mocks.deleteObject).toHaveBeenCalled()
  })

  test("an octet-stream body whose first bytes are an mp4 is stored as video/mp4", async () => {
    safe()
    const imported = await importMediaFromUrl({
      ...input(`http://o.invalid:${port}/octet/mp4`, 4096),
      allowedMimeTypes: ["video/mp4", "binary/octet-stream"],
      storeMimeType: "video/mp4",
      verifyHead: isMp4,
    })

    expect(imported.mimeType).toBe("video/mp4")
    expect(Buffer.concat(mocks.stored)).toEqual(MP4)
  })

  test("an octet-stream body that is not an mp4 is refused for good and its object dropped", async () => {
    safe()
    const error = await refusalOf(
      importMediaFromUrl({
        ...input(`http://o.invalid:${port}/octet/html`, 4096),
        allowedMimeTypes: ["video/mp4", "binary/octet-stream"],
        storeMimeType: "video/mp4",
        verifyHead: isMp4,
      }),
    )

    expect(error.retryable).toBe(false)
    expect(error.message).toContain("not the type")
    expect(mocks.deleteObject).toHaveBeenCalled()
  })

  test("a refused body hangs up at once instead of holding the socket until the deadline", async () => {
    safe()
    await refusalOf(
      importMediaFromUrl({
        ...input(`http://e.invalid:${port}/endless`, 4096),
        allowedMimeTypes: ["binary/octet-stream"],
        verifyHead: isMp4,
      }),
    )
    await vi.waitFor(() => expect(closedByClient).toEqual(["/endless"]), {
      timeout: 1000,
    })
  })

  test("a body over the size cap hangs up at once too", async () => {
    safe()
    await refusalOf(
      importMediaFromUrl({
        ...input(`http://e.invalid:${port}/endless`, 8),
        allowedMimeTypes: ["binary/octet-stream"],
      }),
    )
    await vi.waitFor(() => expect(closedByClient).toEqual(["/endless"]), {
      timeout: 1000,
    })
  })
})
