import { once } from "node:events"
import { createServer, request as httpRequest, type Server } from "node:http"
import { type AddressInfo, connect, type Socket } from "node:net"
import { HttpsProxyAgent } from "https-proxy-agent"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import {
  resolveZaloProxyOptions,
  ZALO_PERSONAL_PROXY_URL_ENV,
} from "../src/lib/proxy"

const PASSWORD = /s3cret/

const listen = async (server: Server): Promise<number> => {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return (server.address() as AddressInfo).port
}

/**
 * A forward proxy like Squid or tinyproxy: tunnels `CONNECT` (every https
 * call, which is all of Zalo) and relays plain http requests, recording the
 * `host:port` each one went to.
 */
const startConnectProxy = async () => {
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

describe("resolveZaloProxyOptions", () => {
  const previous = process.env[ZALO_PERSONAL_PROXY_URL_ENV]
  let upstream: Server
  let upstreamPort: number
  let proxy: Awaited<ReturnType<typeof startConnectProxy>>

  beforeAll(async () => {
    upstream = createServer((request, response) => {
      response.setHeader("set-cookie", ["a=1; Path=/", "b=2; Path=/"])
      response.end(JSON.stringify({ path: request.url }))
    })
    upstreamPort = await listen(upstream)
    proxy = await startConnectProxy()
  })

  afterAll(async () => {
    await proxy.close()
    upstream.close()
  })

  afterEach(() => {
    if (previous === undefined) {
      delete process.env[ZALO_PERSONAL_PROXY_URL_ENV]
    } else {
      process.env[ZALO_PERSONAL_PROXY_URL_ENV] = previous
    }
  })

  it("adds nothing when no proxy is set, so zca-js keeps its defaults", () => {
    delete process.env[ZALO_PERSONAL_PROXY_URL_ENV]
    expect(resolveZaloProxyOptions()).toEqual({})
    process.env[ZALO_PERSONAL_PROXY_URL_ENV] = "   "
    expect(resolveZaloProxyOptions()).toEqual({})
  })

  it("sends zca-js HTTP calls through the proxy, keeping every cookie", async () => {
    process.env[ZALO_PERSONAL_PROXY_URL_ENV] = proxy.url
    const { polyfill } = resolveZaloProxyOptions()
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
    process.env[ZALO_PERSONAL_PROXY_URL_ENV] = proxy.url
    const { agent } = resolveZaloProxyOptions()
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

  it("reuses one set of proxy clients per URL", () => {
    process.env[ZALO_PERSONAL_PROXY_URL_ENV] = proxy.url
    expect(resolveZaloProxyOptions()).toBe(resolveZaloProxyOptions())
  })

  it.each([
    "user:s3cret@203.0.113.7:3128",
    "socks5://user:s3cret@203.0.113.7:1080",
    "http://user:s3cret@ bad host",
  ])("rejects %s without echoing its password", (value) => {
    process.env[ZALO_PERSONAL_PROXY_URL_ENV] = value
    expect(() => resolveZaloProxyOptions()).toThrowError(
      `${ZALO_PERSONAL_PROXY_URL_ENV} must be an http:// or https:// proxy URL`,
    )
    expect(() => resolveZaloProxyOptions()).not.toThrowError(PASSWORD)
  })
})
