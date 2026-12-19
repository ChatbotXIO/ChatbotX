import { once } from "node:events"
import { createServer, request as httpRequest, type Server } from "node:http"
import { type AddressInfo, connect, type Socket } from "node:net"
import { encryptUtils } from "@chatbotx.io/encryption"
import { HttpsProxyAgent } from "https-proxy-agent"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  buildZaloProxyOptions,
  describeZaloProxy,
  encryptZaloProxyUrls,
  MAX_ZALO_PROXIES,
  parseZaloProxyUrl,
  pickWorkingZaloProxy,
  readZaloProxyUrl,
  readZaloProxyUrls,
  ZaloProxyUrlError,
} from "../src/lib/proxy"
import { testZaloProxy } from "../src/lib/proxy-check"

const PASSWORD = /s3cret/

const listen = async (server: Server): Promise<number> => {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return (server.address() as AddressInfo).port
}

/**
 * A forward proxy like Squid or tinyproxy: tunnels `CONNECT` (every https
 * call, which is all of Zalo) and relays plain http requests, recording the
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

describe("buildZaloProxyOptions", () => {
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

  it("adds nothing without a proxy, so zca-js keeps its defaults", () => {
    expect(buildZaloProxyOptions(null)).toEqual({})
    expect(buildZaloProxyOptions(undefined)).toEqual({})
    expect(buildZaloProxyOptions("")).toEqual({})
  })

  it("sends zca-js HTTP calls through the proxy, keeping every cookie", async () => {
    const { polyfill } = buildZaloProxyOptions(proxy.url)
    expect(polyfill).toBeTypeOf("function")
    proxy.targets.length = 0

    // zca-js passes its own `agent` along; the proxied fetch must ignore it.
    const response = await (polyfill as typeof fetch)(
      `http://127.0.0.1:${upstreamPort}/account/logininfo`,
      { method: "POST", body: "v=1", agent: undefined } as RequestInit,
    )

    expect(await response.json()).toEqual({ path: "/account/logininfo" })
    expect(response.headers.getSetCookie()).toEqual([
      "a=1; Path=/",
      "b=2; Path=/",
    ])
    expect(proxy.targets).toEqual([`127.0.0.1:${upstreamPort}`])
  })

  it("gives the listener socket an agent that tunnels through the proxy", async () => {
    const { agent } = buildZaloProxyOptions(proxy.url)
    expect(agent).toBeInstanceOf(HttpsProxyAgent)
    proxy.targets.length = 0

    const body = await new Promise<string>((resolve, reject) => {
      httpRequest(
        `http://127.0.0.1:${upstreamPort}/ws`,
        { agent },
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
    expect(buildZaloProxyOptions(proxy.url)).toBe(
      buildZaloProxyOptions(proxy.url),
    )
    const first = buildZaloProxyOptions(proxy.url).polyfill as typeof fetch
    const second = buildZaloProxyOptions(otherProxy.url)
      .polyfill as typeof fetch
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
  ])("rejects %s without echoing its password", (value) => {
    expect(() => buildZaloProxyOptions(value)).toThrowError(ZaloProxyUrlError)
    expect(() => buildZaloProxyOptions(value)).not.toThrowError(PASSWORD)
  })
})

describe("proxy lists", () => {
  const session = { v: 1 as const, iv: "iv", text: "x", tag: "t" }
  const A = "http://user:pass@203.0.113.7:3128"
  const B = "http://203.0.113.8:8080"

  it("stores the list encrypted and reads the proxy in use", async () => {
    const proxy = await encryptZaloProxyUrls("uid-1", [A, B])
    expect(JSON.stringify(proxy)).not.toContain("pass")
    const auth = { zaloUserId: "uid-1", session, proxy }
    expect(await readZaloProxyUrls(auth)).toEqual([`${A}/`, `${B}/`])
    expect(await readZaloProxyUrl(auth)).toBe(`${A}/`)
    expect(await readZaloProxyUrl({ ...auth, proxyActive: 1 })).toBe(`${B}/`)
    // Past the end of a shorter list: back to the first.
    expect(await readZaloProxyUrl({ ...auth, proxyActive: 5 })).toBe(`${A}/`)
  })

  it("reads a proxy saved before lists existed as a list of one", async () => {
    const proxy = await encryptUtils.encryptObject(
      { url: `${A}/` },
      "zaloPersonal:proxy:uid-1",
    )
    const auth = { zaloUserId: "uid-1", session, proxy }
    expect(await readZaloProxyUrls(auth)).toEqual([`${A}/`])
    expect(await readZaloProxyUrl(auth)).toBe(`${A}/`)
  })

  it("refuses an empty list, a too long one and a bad URL", async () => {
    await expect(encryptZaloProxyUrls("uid-1", [])).rejects.toThrow(
      ZaloProxyUrlError,
    )
    await expect(
      encryptZaloProxyUrls("uid-1", new Array(MAX_ZALO_PROXIES + 1).fill(A)),
    ).rejects.toThrow(ZaloProxyUrlError)
    await expect(
      encryptZaloProxyUrls("uid-1", [A, "socks5://x:1"]),
    ).rejects.toThrow(ZaloProxyUrlError)
  })
})

describe("pickWorkingZaloProxy", () => {
  const urls = ["a", "b", "c"]
  const working =
    (...alive: string[]) =>
    (url: string) =>
      Promise.resolve({ ok: alive.includes(url) })

  it("keeps the proxy in use when it answers", async () => {
    expect(await pickWorkingZaloProxy(urls, 1, working("b", "c"))).toEqual({
      status: "ok",
      index: 1,
    })
  })

  it("moves to the next working one, wrapping round", async () => {
    expect(await pickWorkingZaloProxy(urls, 1, working("c"))).toEqual({
      status: "switched",
      index: 2,
    })
    expect(await pickWorkingZaloProxy(urls, 2, working("a", "b"))).toEqual({
      status: "switched",
      index: 0,
    })
  })

  it("reports when none answers", async () => {
    expect(await pickWorkingZaloProxy(urls, 0, working())).toEqual({
      status: "allDead",
    })
  })
})

describe("describeZaloProxy", () => {
  it("shows the host and port, never the password", () => {
    expect(describeZaloProxy("http://user:s3cret@203.0.113.7:3128")).toEqual({
      host: "203.0.113.7",
      port: 3128,
      hasAuth: true,
    })
    expect(describeZaloProxy("https://proxy.example")).toEqual({
      host: "proxy.example",
      port: 443,
      hasAuth: false,
    })
    expect(parseZaloProxyUrl(" http://[::1]:8080 ").hostname).toBe("[::1]")
  })
})

describe("testZaloProxy", () => {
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
    // would when the tunnel does not reach Zalo.
    plainUpstream = createServer((_request, response) => response.end("no"))
    target = { host: "127.0.0.1", port: await listen(plainUpstream) }
  })

  afterAll(async () => {
    await Promise.all(proxies.map((proxy) => proxy.close()))
    plainUpstream.close()
  })

  it("refuses a malformed URL", async () => {
    expect(await testZaloProxy("socks5://203.0.113.7:1080")).toEqual({
      ok: false,
      reason: "invalidUrl",
    })
  })

  it("reports a proxy nothing answers at", async () => {
    const server = createServer()
    const port = await listen(server)
    server.close()
    await once(server, "close")
    expect(await testZaloProxy(`http://127.0.0.1:${port}`, { target })).toEqual(
      { ok: false, reason: "unreachable" },
    )
  })

  it("tells a refused password apart from a refused tunnel", async () => {
    const needsAuth = await start({ connectStatus: 407 })
    const forbidden = await start({ connectStatus: 403 })
    expect(
      await testZaloProxy(needsAuth.url.replace("//", "//u:s3cret@"), {
        target,
      }),
    ).toEqual({ ok: false, reason: "authFailed" })
    expect(await testZaloProxy(forbidden.url, { target })).toEqual({
      ok: false,
      reason: "rejected",
    })
  })

  it("reports a tunnel that does not reach a TLS server", async () => {
    const proxy = await start()
    expect(await testZaloProxy(proxy.url, { target })).toEqual({
      ok: false,
      reason: "zaloUnreachable",
    })
    expect(proxy.targets).toEqual([`127.0.0.1:${target.port}`])
  })

  it("gives up after the timeout", async () => {
    // Accepts the connection and never answers.
    const silent = createServer()
    silent.on("connect", () => undefined)
    const port = await listen(silent)
    const result = await testZaloProxy(`http://127.0.0.1:${port}`, {
      target,
      timeoutMs: 200,
    })
    silent.closeAllConnections()
    silent.close()
    expect(result).toEqual({ ok: false, reason: "timeout" })
  })
})
