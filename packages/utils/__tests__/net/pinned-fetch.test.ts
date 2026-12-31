import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { Agent } from "undici"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  parseRetryAfterSeconds,
  pinnedGet,
  pinnedPost,
} from "../../src/net/pinned-fetch"

type Seen = { host: string | undefined; url: string | undefined }

// undici's promise-form close() re-enters close(callback); count only the
// outer, callback-less calls.
const closeCalls = (spy: { mock: { calls: unknown[][] } }): number =>
  spy.mock.calls.filter((args) => args.length === 0).length

describe("pinnedGet with a real undici connection", () => {
  let server: Server
  let port: number
  let seen: Seen[]
  let respond: (response: import("node:http").ServerResponse) => void

  beforeEach(async () => {
    seen = []
    respond = (response) => {
      response.statusCode = 200
      response.end("ok")
    }
    server = createServer((request: IncomingMessage, response) => {
      seen.push({ host: request.headers.host, url: request.url })
      respond(response)
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    port = (server.address() as AddressInfo).port
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })

  test("dials the pinned address while Host keeps the original hostname", async () => {
    // `pinned.test` does not resolve (reserved TLD): reaching the local server
    // proves the socket went to the pinned IP, not to the URL hostname.
    const response = await pinnedGet({
      address: "127.0.0.1",
      url: `http://pinned.test:${port}/x`,
    })

    expect(await response.text()).toBe("ok")
    expect(seen).toEqual([{ host: `pinned.test:${port}`, url: "/x" }])
  })

  test("without the pin the hostname does not reach the local server", async () => {
    const { fetch: undiciFetch } = await import("undici")
    const unpinned = new Agent()
    await expect(
      undiciFetch(`http://pinned.test:${port}/x`, { dispatcher: unpinned }),
    ).rejects.toThrow()
    await unpinned.close()
    expect(seen).toEqual([])
  })

  test("closes the dispatcher once when the body is read, and on error", async () => {
    const close = vi.spyOn(Agent.prototype, "close")
    const response = await pinnedGet({
      address: "127.0.0.1",
      url: `http://pinned.test:${port}/x`,
    })
    await response.text()
    expect(closeCalls(close)).toBe(1)

    await expect(
      pinnedGet({ address: "127.0.0.1", url: "http://pinned.test:1/x" }),
    ).rejects.toThrow()
    expect(closeCalls(close)).toBe(2)
  })

  test("closes the dispatcher when the request is aborted", async () => {
    respond = () => undefined
    const close = vi.spyOn(Agent.prototype, "close")
    const controller = new AbortController()
    const pending = pinnedGet({
      address: "127.0.0.1",
      signal: controller.signal,
      url: `http://pinned.test:${port}/hang`,
    })
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    controller.abort()
    await expect(pending).rejects.toThrow()
    expect(closeCalls(close)).toBe(1)
  })
})

describe("pinnedPost with a real undici connection", () => {
  let server: Server
  let port: number
  let seen: {
    host: string | undefined
    method: string | undefined
    body: string
  }[]
  let status = 200
  let location: string | undefined
  let retryAfter: string | undefined

  beforeEach(async () => {
    seen = []
    status = 200
    location = undefined
    retryAfter = undefined
    server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on("data", (chunk) => chunks.push(chunk))
      request.on("end", () => {
        seen.push({
          host: request.headers.host,
          method: request.method,
          body: Buffer.concat(chunks).toString(),
        })
        response.statusCode = status
        if (location) {
          response.setHeader("location", location)
        }
        if (retryAfter) {
          response.setHeader("retry-after", retryAfter)
        }
        response.end("done")
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    port = (server.address() as AddressInfo).port
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })

  test("dials the pinned address and keeps the Host header", async () => {
    const result = await pinnedPost({
      addresses: ["127.0.0.1"],
      body: '{"a":1}',
      url: `http://pinned.test:${port}/hook`,
    })
    expect(result.status).toBe(200)
    expect(seen).toEqual([
      { host: `pinned.test:${port}`, method: "POST", body: '{"a":1}' },
    ])
  })

  test("returns a 302 as a status and does not follow it", async () => {
    status = 302
    location = `http://pinned.test:${port}/elsewhere`
    const result = await pinnedPost({
      addresses: ["127.0.0.1"],
      body: "x",
      url: `http://pinned.test:${port}/hook`,
    })
    expect(result.status).toBe(302)
    expect(seen).toHaveLength(1)
  })

  test("closes the dispatcher on success and on error", async () => {
    const close = vi.spyOn(Agent.prototype, "close")
    await pinnedPost({
      addresses: ["127.0.0.1"],
      body: "x",
      url: `http://pinned.test:${port}/hook`,
    })
    expect(closeCalls(close)).toBe(1)

    close.mockClear()
    await expect(
      pinnedPost({
        addresses: ["127.0.0.1"],
        body: "x",
        url: "http://pinned.test:1/hook",
      }),
    ).rejects.toThrow()
    expect(closeCalls(close)).toBe(1)
  })
  test("returns Retry-After in seconds", async () => {
    status = 429
    retryAfter = "120"
    const result = await pinnedPost({
      addresses: ["127.0.0.1"],
      body: "x",
      url: `http://pinned.test:${port}/hook`,
    })
    expect(result).toEqual({
      status: 429,
      retryAfterSeconds: 120,
      location: null,
    })
  })

  test("moves on to the next address only after a connect failure", async () => {
    // 127.0.0.2 has no listener on this port: ECONNREFUSED, nothing was sent.
    const result = await pinnedPost({
      addresses: ["127.0.0.2", "127.0.0.1"],
      body: "x",
      connectTimeoutMs: 500,
      url: `http://pinned.test:${port}/hook`,
    })
    expect(result.status).toBe(200)
    expect(seen).toHaveLength(1)
  })

  test("does not try another address after the server answered", async () => {
    status = 500
    const result = await pinnedPost({
      addresses: ["127.0.0.1", "127.0.0.1"],
      body: "x",
      url: `http://pinned.test:${port}/hook`,
    })
    expect(result.status).toBe(500)
    expect(seen).toHaveLength(1)
  })

  test("rejects when every address fails to connect", async () => {
    await expect(
      pinnedPost({
        addresses: ["127.0.0.2", "127.0.0.3"],
        body: "x",
        connectTimeoutMs: 500,
        url: `http://pinned.test:${port}/hook`,
      }),
    ).rejects.toThrow()
    expect(seen).toEqual([])
  })
})

describe("parseRetryAfterSeconds", () => {
  const now = new Date("2026-01-01T00:00:00Z")

  test.each([
    [null, null],
    ["", null],
    ["30", 30],
    ["  7 ", 7],
    ["Thu, 01 Jan 2026 00:01:00 GMT", 60],
    ["Wed, 31 Dec 2025 23:00:00 GMT", 0],
    ["soon", null],
  ])("%s -> %s", (value, expected) => {
    expect(parseRetryAfterSeconds(value, now)).toBe(expected)
  })
})
