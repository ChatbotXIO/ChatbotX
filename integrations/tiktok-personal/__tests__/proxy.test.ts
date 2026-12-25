import { once } from "node:events"
import { createServer, request as httpRequest, type Server } from "node:http"
import { type AddressInfo, connect, type Socket } from "node:net"
import { ChannelErrorCategory } from "@chatbotx.io/sdk"
import { HttpsProxyAgent } from "https-proxy-agent"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { toTiktokPersonalChannelError } from "../src/lib/error-mapper"
import {
  buildTiktokProxyOptions,
  decryptTiktokProxyUrls,
  describeTiktokProxy,
  encryptTiktokProxyUrls,
  MAX_TIKTOK_PROXIES,
  parseTiktokProxyUrl,
  pickWorkingTiktokProxy,
  readTiktokProxyUrl,
  readTiktokProxyUrls,
  TiktokProxyBlockedError,
  TiktokProxyUrlError,
  type TiktokProxyVet,
  toTiktokQrLoginProxy,
  type VettedTiktokProxy,
  vetTiktokProxyUrl,
} from "../src/lib/proxy"
import {
  findWorkingTiktokProxy,
  lookupTiktokProxyGeo,
  lookupTiktokProxyTimezone,
  testTiktokProxy,
} from "../src/lib/proxy-check"

const PASSWORD = /s3cret/

/** The fake proxies listen on loopback, which the real SSRF check refuses. */
const allowLoopback: TiktokProxyVet = () =>
  Promise.resolve({ unsafe: false, resolvedIps: ["127.0.0.1"] })

/** A proxy as the SSRF check passes it: pinned to the fake proxy's address. */
const loopback = (url: string): VettedTiktokProxy => ({
  url: parseTiktokProxyUrl(url).href,
  address: "127.0.0.1",
})

const listen = async (server: Server): Promise<number> => {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return (server.address() as AddressInfo).port
}

/**
 * A forward proxy like Squid or tinyproxy: tunnels `CONNECT` (every https
 * call, which is all of TikTok) and relays plain http requests, recording the
 * `host:port` each one went to. With `connectStatus`, it answers every
 * `CONNECT` with that status instead of a tunnel.
 */
const startConnectProxy = async (options: { connectStatus?: number } = {}) => {
  const targets: string[] = []
  const sockets = new Set<Socket>()
  const server = createServer((request, response) => {
    const target = new URL(request.url ?? "")
    targets.push(target.host)
    request.pipe(
      httpRequest(
        target,
        { method: request.method, headers: request.headers },
        (upstreamResponse) => {
          response.writeHead(
            upstreamResponse.statusCode ?? 502,
            upstreamResponse.headers,
          )
          upstreamResponse.pipe(response)
        },
      ),
    )
  })
  server.on("connect", (request, clientSocket: Socket, head) => {
    const target = request.url ?? ""
    targets.push(target)
    if (options.connectStatus) {
      clientSocket.end(`HTTP/1.1 ${options.connectStatus} No\r\n\r\n`)
      return
    }
    const [host, port] = target.split(":")
    const upstream = connect(Number(port), host, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
      upstream.write(head)
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    for (const socket of [clientSocket, upstream]) {
      sockets.add(socket)
      socket.on("error", () => undefined)
      socket.on("close", () => sockets.delete(socket))
    }
  })
  const port = await listen(server)
  return {
    url: `http://127.0.0.1:${port}`,
    targets,
    close: async () => {
      for (const socket of sockets) {
        socket.destroy()
      }
      server.close()
      await once(server, "close")
    },
  }
}

describe("buildTiktokProxyOptions", () => {
  let upstream: Server
  let upstreamPort: number
  let proxy: Awaited<ReturnType<typeof startConnectProxy>>
  let otherProxy: Awaited<ReturnType<typeof startConnectProxy>>

  beforeAll(async () => {
    upstream = createServer((request, response) => {
      response.setHeader("set-cookie", ["a=1; Path=/", "b=2; Path=/"])
      response.end(JSON.stringify({ path: request.url }))
    })
    upstreamPort = await listen(upstream)
    proxy = await startConnectProxy()
    otherProxy = await startConnectProxy()
  })

  afterAll(async () => {
    await proxy.close()
    await otherProxy.close()
    upstream.close()
  })

  it("adds nothing without a proxy, so tca-js keeps its defaults", () => {
    expect(buildTiktokProxyOptions(null)).toEqual({})
    expect(buildTiktokProxyOptions(undefined)).toEqual({})
  })

  it("sends tca-js HTTP calls through the proxy, keeping every cookie", async () => {
    const options = buildTiktokProxyOptions(loopback(proxy.url))
    expect(options.fetch).toBeTypeOf("function")
    proxy.targets.length = 0

    const response = await (options.fetch as typeof fetch)(
      `http://127.0.0.1:${upstreamPort}/api/v1/im/message`,
      { method: "POST", body: "v=1" },
    )

    expect(await response.json()).toEqual({ path: "/api/v1/im/message" })
    expect(response.headers.getSetCookie()).toEqual([
      "a=1; Path=/",
      "b=2; Path=/",
    ])
    expect(proxy.targets).toEqual([`127.0.0.1:${upstreamPort}`])
  })

  it("gives the message socket an agent that tunnels through the proxy", async () => {
    const { wsAgent } = buildTiktokProxyOptions(loopback(proxy.url))
    expect(wsAgent).toBeInstanceOf(HttpsProxyAgent)
    proxy.targets.length = 0

    const body = await new Promise<string>((resolve, reject) => {
      httpRequest(
        `http://127.0.0.1:${upstreamPort}/ws`,
        { agent: wsAgent as HttpsProxyAgent<string> },
        (response) => {
          let text = ""
          response.on("data", (chunk) => {
            text += chunk
          })
          response.on("end", () => resolve(text))
        },
      )
        .on("error", reject)
        .end()
    })

    expect(JSON.parse(body)).toEqual({ path: "/ws" })
    expect(proxy.targets).toEqual([`127.0.0.1:${upstreamPort}`])
  })

  it("keeps two channels' proxies apart and reuses one set per URL", async () => {
    expect(buildTiktokProxyOptions(loopback(proxy.url))).toBe(
      buildTiktokProxyOptions(loopback(proxy.url)),
    )
    const first = buildTiktokProxyOptions(loopback(proxy.url))
      .fetch as typeof fetch
    const second = buildTiktokProxyOptions(loopback(otherProxy.url))
      .fetch as typeof fetch
    proxy.targets.length = 0
    otherProxy.targets.length = 0

    await (await first(`http://127.0.0.1:${upstreamPort}/one`)).text()
    await (await second(`http://127.0.0.1:${upstreamPort}/two`)).text()

    expect(proxy.targets).toEqual([`127.0.0.1:${upstreamPort}`])
    expect(otherProxy.targets).toEqual([`127.0.0.1:${upstreamPort}`])
  })

  it.each([
    "user:s3cret@203.0.113.7:3128",
    "socks5://user:s3cret@203.0.113.7:1080",
    "http://user:s3cret@ bad host",
    "http://user:s3cret@203.0.113.7:3128/path",
    "http://user:s3cret@a.example,b.example:3128",
  ])("rejects %s without echoing its password", async (value) => {
    const vetting = vetTiktokProxyUrl(value, allowLoopback)
    await expect(vetting).rejects.toThrowError(TiktokProxyUrlError)
    await expect(vetting).rejects.not.toThrowError(PASSWORD)
  })
})

describe("proxy lists", () => {
  const session = { v: 1 as const, iv: "iv", text: "x", tag: "t" }
  const A = "http://user:pass@203.0.113.7:3128"
  const B = "http://203.0.113.8:8080"

  it("stores the list encrypted and reads the proxy in use", async () => {
    const proxy = await encryptTiktokProxyUrls({ tiktokUserId: "uid-1" }, [
      A,
      B,
    ])
    expect(JSON.stringify(proxy)).not.toContain("pass")
    const auth = { tiktokUserId: "uid-1", session, proxy }
    expect(await readTiktokProxyUrls(auth)).toEqual([`${A}/`, `${B}/`])
    expect(await readTiktokProxyUrl(auth)).toBe(`${A}/`)
    expect(await readTiktokProxyUrl({ ...auth, proxyActive: 1 })).toBe(`${B}/`)
    // Past the end of a shorter list: back to the first.
    expect(await readTiktokProxyUrl({ ...auth, proxyActive: 5 })).toBe(`${A}/`)
  })

  it("reads nothing for an account without proxies", async () => {
    const auth = { tiktokUserId: "uid-1", session }
    expect(await readTiktokProxyUrls(auth)).toEqual([])
    expect(await readTiktokProxyUrl(auth)).toBeNull()
  })

  it("binds a list to its owner: another account or a login cannot read it", async () => {
    const proxy = await encryptTiktokProxyUrls({ tiktokUserId: "uid-1" }, [A])
    await expect(
      decryptTiktokProxyUrls({ tiktokUserId: "uid-2" }, proxy),
    ).rejects.toThrow()
    await expect(
      decryptTiktokProxyUrls({ qrLoginId: "uid-1" }, proxy),
    ).rejects.toThrow()

    const forLogin = await encryptTiktokProxyUrls({ qrLoginId: "login-1" }, [
      A,
      B,
    ])
    expect(
      await decryptTiktokProxyUrls({ qrLoginId: "login-1" }, forLogin),
    ).toEqual([`${A}/`, `${B}/`])
    await expect(
      decryptTiktokProxyUrls({ qrLoginId: "login-2" }, forLogin),
    ).rejects.toThrow()
  })

  it("refuses an empty list, a too long one and a bad URL", async () => {
    const owner = { tiktokUserId: "uid-1" }
    await expect(encryptTiktokProxyUrls(owner, [])).rejects.toThrow(
      TiktokProxyUrlError,
    )
    await expect(
      encryptTiktokProxyUrls(owner, new Array(MAX_TIKTOK_PROXIES + 1).fill(A)),
    ).rejects.toThrow(TiktokProxyUrlError)
    await expect(
      encryptTiktokProxyUrls(owner, [A, "socks5://x:1"]),
    ).rejects.toThrow(TiktokProxyUrlError)
  })
})

describe("pickWorkingTiktokProxy", () => {
  const urls = ["a", "b", "c"]
  const working =
    (...alive: string[]) =>
    (url: string) =>
      Promise.resolve({ ok: alive.includes(url) })

  it("keeps the proxy in use when it answers", async () => {
    expect(await pickWorkingTiktokProxy(urls, 1, working("b", "c"))).toEqual({
      status: "ok",
      index: 1,
    })
  })

  it("moves to the next working one, wrapping round", async () => {
    expect(await pickWorkingTiktokProxy(urls, 1, working("c"))).toEqual({
      status: "switched",
      index: 2,
    })
    expect(await pickWorkingTiktokProxy(urls, 2, working("a", "b"))).toEqual({
      status: "switched",
      index: 0,
    })
  })

  it("hands the test each proxy's place in the list", async () => {
    const seen: [string, number][] = []
    await pickWorkingTiktokProxy(urls, 1, (url, index) => {
      seen.push([url, index])
      return Promise.resolve({ ok: false })
    })
    expect(seen).toEqual([
      ["b", 1],
      ["c", 2],
      ["a", 0],
    ])
  })

  it("reports when none answers", async () => {
    expect(await pickWorkingTiktokProxy(urls, 0, working())).toEqual({
      status: "allDead",
    })
  })
})

describe("describeTiktokProxy", () => {
  it("shows the host and port, never the password", () => {
    expect(describeTiktokProxy("http://user:s3cret@203.0.113.7:3128")).toEqual({
      host: "203.0.113.7",
      port: 3128,
      hasAuth: true,
    })
    expect(describeTiktokProxy("https://proxy.example")).toEqual({
      host: "proxy.example",
      port: 443,
      hasAuth: false,
    })
    expect(parseTiktokProxyUrl(" http://[::1]:8080 ").hostname).toBe("[::1]")
  })
})

describe("testTiktokProxy", () => {
  let plainUpstream: Server
  let target: { host: string; port: number }
  const proxies: Awaited<ReturnType<typeof startConnectProxy>>[] = []
  const start = async (options?: { connectStatus?: number }) => {
    const proxy = await startConnectProxy(options)
    proxies.push(proxy)
    return proxy
  }

  beforeAll(async () => {
    // Answers in plain HTTP: a TLS handshake through the tunnel fails, as it
    // would when the tunnel does not reach TikTok.
    plainUpstream = createServer((_request, response) => response.end("no"))
    target = { host: "127.0.0.1", port: await listen(plainUpstream) }
  })

  afterAll(async () => {
    await Promise.all(proxies.map((proxy) => proxy.close()))
    plainUpstream.close()
  })

  it("refuses a malformed URL", async () => {
    expect(await testTiktokProxy("socks5://203.0.113.7:1080")).toEqual({
      ok: false,
      reason: "invalidUrl",
    })
  })

  it("reports a proxy nothing answers at", async () => {
    const server = createServer()
    const port = await listen(server)
    server.close()
    await once(server, "close")
    expect(
      await testTiktokProxy(`http://127.0.0.1:${port}`, {
        target,
        vet: allowLoopback,
      }),
    ).toEqual({ ok: false, reason: "unreachable", detail: "ECONNREFUSED" })
  })

  it("tells a refused password apart from a refused tunnel", async () => {
    const needsAuth = await start({ connectStatus: 407 })
    const forbidden = await start({ connectStatus: 403 })
    expect(
      await testTiktokProxy(needsAuth.url.replace("//", "//u:s3cret@"), {
        target,
        vet: allowLoopback,
      }),
    ).toEqual({ ok: false, reason: "authFailed", detail: "status 407" })
    expect(
      await testTiktokProxy(forbidden.url, { target, vet: allowLoopback }),
    ).toEqual({
      ok: false,
      reason: "rejected",
      detail: "status 403",
    })
  })

  it("reports a tunnel that does not reach a TLS server", async () => {
    const proxy = await start()
    expect(
      await testTiktokProxy(proxy.url, { target, vet: allowLoopback }),
    ).toEqual({
      ok: false,
      reason: "tiktokUnreachable",
      // The TLS error's code; its name depends on the OpenSSL build.
      detail: expect.any(String),
    })
    expect(proxy.targets).toEqual([`127.0.0.1:${target.port}`])
  })

  it("gives up after the timeout", async () => {
    // Accepts the connection and never answers.
    const silent = createServer()
    silent.on("connect", () => undefined)
    const port = await listen(silent)
    const result = await testTiktokProxy(`http://127.0.0.1:${port}`, {
      target,
      vet: allowLoopback,
      timeoutMs: 200,
    })
    silent.closeAllConnections()
    silent.close()
    expect(result).toEqual({
      ok: false,
      reason: "timeout",
      detail: "connecting to the proxy",
    })
  })
})

/**
 * The proxy's name is resolved once, by the SSRF check, and every connection
 * goes to the address that check passed: a second lookup by Node could land
 * elsewhere (DNS rebinding, split-horizon DNS). `.invalid` never resolves, so
 * a socket that reaches the fake proxy went to the vetted address.
 */
describe("SSRF pinning", () => {
  const vetAs =
    (address: string): TiktokProxyVet =>
    () =>
      Promise.resolve({ unsafe: false, resolvedIps: [address] })
  let plainUpstream: Server
  let target: { host: string; port: number }
  let proxy: Awaited<ReturnType<typeof startConnectProxy>>
  let proxyPort: number

  beforeAll(async () => {
    plainUpstream = createServer((_request, response) => response.end("no"))
    target = { host: "127.0.0.1", port: await listen(plainUpstream) }
    proxy = await startConnectProxy()
    proxyPort = Number(new URL(proxy.url).port)
  })

  afterAll(async () => {
    await proxy.close()
    plainUpstream.close()
  })

  it("tests the proxy at the vetted address, never resolving its name again", async () => {
    proxy.targets.length = 0
    expect(
      await testTiktokProxy(`http://proxy.invalid:${proxyPort}`, {
        target,
        vet: vetAs("127.0.0.1"),
      }),
    ).toEqual({
      ok: false,
      reason: "tiktokUnreachable",
      detail: expect.any(String),
    })
    expect(proxy.targets).toEqual([`127.0.0.1:${target.port}`])
  })

  it("refuses a private address before any socket opens", async () => {
    proxy.targets.length = 0
    // The real check: a loopback literal is blocked without a DNS lookup.
    expect(await testTiktokProxy(proxy.url, { target })).toEqual({
      ok: false,
      reason: "blocked",
      detail: "privateIp",
    })
    expect(
      await testTiktokProxy(`http://proxy.invalid:${proxyPort}`, {
        target,
        vet: () => Promise.resolve({ unsafe: true, reason: "lookupFailed" }),
      }),
    ).toEqual({ ok: false, reason: "blocked", detail: "lookupFailed" })
    expect(
      await testTiktokProxy(`http://proxy.invalid:${proxyPort}`, {
        target,
        vet: () => Promise.resolve({ unsafe: true }),
      }),
    ).toEqual({ ok: false, reason: "blocked", detail: "noPublicAddress" })
    expect(proxy.targets).toEqual([])
  })

  it("vets a stored proxy again when it picks a working one", async () => {
    const found = await findWorkingTiktokProxy(
      [proxy.url, `http://u:s3cret@proxy.invalid:${proxyPort}`],
      0,
      {
        target: { ...target, rejectUnauthorized: false },
        vet: vetAs("127.0.0.1"),
      },
    )
    // Both fail the TLS step against the plain upstream: none works. Each
    // try is reported as host:port, never with its password.
    expect(found).toEqual({
      status: "allDead",
      attempts: [
        {
          index: 0,
          proxy: `127.0.0.1:${proxyPort}`,
          ok: false,
          reason: "tiktokUnreachable",
          detail: expect.any(String),
        },
        {
          index: 1,
          proxy: `proxy.invalid:${proxyPort}`,
          ok: false,
          reason: "tiktokUnreachable",
          detail: expect.any(String),
        },
      ],
    })
    expect(JSON.stringify(found)).not.toMatch(PASSWORD)
    const blocked = await findWorkingTiktokProxy([proxy.url], 0, { target })
    expect(blocked).toEqual({
      status: "allDead",
      attempts: [
        {
          index: 0,
          proxy: `127.0.0.1:${proxyPort}`,
          ok: false,
          reason: "blocked",
          detail: "privateIp",
        },
      ],
    })
  })

  it("reports every proxy it tried, in list order from the one in use", async () => {
    const found = await findWorkingTiktokProxy(
      ["not a url", `http://proxy.invalid:${proxyPort}`],
      1,
      { target, vet: vetAs("127.0.0.1") },
    )
    expect(
      found.attempts.map(({ index, proxy, ok, reason }) => ({
        index,
        proxy,
        ok,
        reason,
      })),
    ).toEqual([
      {
        index: 1,
        proxy: `proxy.invalid:${proxyPort}`,
        ok: false,
        reason: "tiktokUnreachable",
      },
      { index: 0, proxy: "invalid", ok: false, reason: "invalidUrl" },
    ])
  })

  it("sends tca-js calls to the vetted address, credentials kept", async () => {
    const upstream = createServer((request, response) =>
      response.end(JSON.stringify({ path: request.url })),
    )
    const upstreamPort = await listen(upstream)
    const vetted = await vetTiktokProxyUrl(
      `http://u:s3cret@proxy.invalid:${proxyPort}`,
      vetAs("127.0.0.1"),
    )
    expect(vetted.address).toBe("127.0.0.1")
    const options = buildTiktokProxyOptions(vetted)
    proxy.targets.length = 0
    const response = await (options.fetch as typeof fetch)(
      `http://127.0.0.1:${upstreamPort}/pinned`,
    )
    expect(await response.json()).toEqual({ path: "/pinned" })
    expect(proxy.targets).toEqual([`127.0.0.1:${upstreamPort}`])
    upstream.close()
  })

  it("opens the message socket at the vetted address, TLS still checked against the name", async () => {
    const vetted = await vetTiktokProxyUrl(
      "https://proxy.example:8443",
      vetAs("198.18.0.1"),
    )
    const { wsAgent } = buildTiktokProxyOptions(vetted)
    const connectOpts = (wsAgent as unknown as { connectOpts: object })
      .connectOpts
    expect(connectOpts).toMatchObject({
      host: "198.18.0.1",
      port: 8443,
      servername: "proxy.example",
    })
  })

  it("keeps a proxy that failed the check from being used", async () => {
    await expect(
      vetTiktokProxyUrl("http://127.0.0.1:3128"),
    ).rejects.toThrowError(TiktokProxyBlockedError)
    await expect(
      vetTiktokProxyUrl("http://proxy.example:3128", () =>
        Promise.reject(new Error("down")),
      ),
    ).rejects.toThrowError(TiktokProxyBlockedError)
    // A login through it fails like one through a dead proxy (failover).
    expect(
      toTiktokPersonalChannelError(new TiktokProxyBlockedError()).category,
    ).toBe(ChannelErrorCategory.NETWORK_ERROR)
  })

  it("points Chrome at the vetted address", async () => {
    expect(
      toTiktokQrLoginProxy(
        await vetTiktokProxyUrl(
          "http://us%40er:s3c%3Aret@proxy.example:3128",
          vetAs("198.51.100.7"),
        ),
      ),
    ).toEqual({
      server: "http://198.51.100.7:3128",
      username: "us@er",
      password: "s3c:ret",
    })
    // An https proxy keeps its name for the TLS check; Chrome maps it.
    expect(
      toTiktokQrLoginProxy(
        await vetTiktokProxyUrl("https://proxy.example", vetAs("2001:4860::8")),
      ),
    ).toEqual({
      server: "https://proxy.example",
      hostResolverRules: "MAP proxy.example [2001:4860::8]",
    })
  })
})

describe("the QR login's time zone", () => {
  const proxy = loopback("http://127.0.0.1:3128")
  const answering =
    (body: unknown, status = 200): typeof fetch =>
    () =>
      Promise.resolve(Response.json(body, { status }))

  it("runs Chrome in the proxy's time zone", () => {
    expect(toTiktokQrLoginProxy(proxy, "Asia/Ho_Chi_Minh")).toEqual({
      server: "http://127.0.0.1:3128",
      timezone: "Asia/Ho_Chi_Minh",
    })
    expect(toTiktokQrLoginProxy(proxy, null)).toEqual({
      server: "http://127.0.0.1:3128",
    })
  })

  it("reads the time zone of the proxy's exit address", async () => {
    await expect(
      lookupTiktokProxyTimezone(proxy, {
        fetch: answering({ country: "VN", timezone: "Asia/Ho_Chi_Minh" }),
      }),
    ).resolves.toBe("Asia/Ho_Chi_Minh")
  })

  it("gives null for an unknown zone, an error answer or a failed call", async () => {
    await expect(
      lookupTiktokProxyTimezone(proxy, {
        fetch: answering({ timezone: "Mars/Olympus --flag" }),
      }),
    ).resolves.toBeNull()
    await expect(
      lookupTiktokProxyTimezone(proxy, {
        fetch: answering({ timezone: "Asia/Ho_Chi_Minh" }, 429),
      }),
    ).resolves.toBeNull()
    await expect(
      lookupTiktokProxyTimezone(proxy, {
        fetch: () => Promise.reject(new Error("proxy down")),
      }),
    ).resolves.toBeNull()
  })

  it("reads where the proxy's exit address is, keeping only short text", async () => {
    await expect(
      lookupTiktokProxyGeo(proxy, {
        fetch: answering({
          ip: "203.0.113.7",
          country: "VN",
          region: "Ho Chi Minh",
          city: "Ho Chi Minh City",
          org: "AS45899 VNPT Corp",
          timezone: "Asia/Ho_Chi_Minh",
          readme: "x".repeat(500),
        }),
      }),
    ).resolves.toEqual({
      ip: "203.0.113.7",
      country: "VN",
      region: "Ho Chi Minh",
      city: "Ho Chi Minh City",
      org: "AS45899 VNPT Corp",
      timezone: "Asia/Ho_Chi_Minh",
    })
    await expect(
      lookupTiktokProxyGeo(proxy, {
        fetch: answering({ ip: 42, org: "y".repeat(200) }),
      }),
    ).resolves.toEqual({
      ip: null,
      country: null,
      region: null,
      city: null,
      org: null,
      timezone: null,
    })
  })
})
