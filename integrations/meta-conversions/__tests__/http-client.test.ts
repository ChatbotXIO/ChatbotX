import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import { classifySendFailure } from "../src/exception"

const STALL_TIMEOUT_MS = 300
const DEADLINE_SLACK_MS = 2000

let server: Server
const openSockets = new Set<{ destroy: () => void }>()

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url?.endsWith("/stalled-body")) {
      // Headers arrive at once, the body never completes.
      res.writeHead(200, { "content-type": "application/json" })
      res.write('{"events_received":')
      return
    }
    res.writeHead(200, { "content-type": "application/json" })
    res.end('{"events_received":1}')
  })
  server.on("connection", (socket) => {
    openSockets.add(socket)
    socket.on("close", () => openSockets.delete(socket))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  vi.doMock("../src/constants", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../src/constants")>()),
    API_URL: `http://127.0.0.1:${port}`,
  }))
})

afterAll(async () => {
  for (const socket of openSockets) {
    socket.destroy()
  }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  vi.doUnmock("../src/constants")
})

describe("Meta Conversions http client deadline", () => {
  test("a body that stalls after the headers rejects within the deadline as outcome-unknown", async () => {
    const { metaConversionsGraphClient } = await import(
      "../src/lib/http-client"
    )
    const startedAt = Date.now()

    const error = await metaConversionsGraphClient
      .post("stalled-body", { json: {}, timeout: STALL_TIMEOUT_MS })
      .catch((caught: unknown) => caught)

    expect(Date.now() - startedAt).toBeLessThan(
      STALL_TIMEOUT_MS + DEADLINE_SLACK_MS,
    )
    expect(classifySendFailure(error)).toBe("unknown")
  })

  test("a complete response within the deadline resolves", async () => {
    const { metaConversionsGraphClient } = await import(
      "../src/lib/http-client"
    )

    await expect(
      metaConversionsGraphClient.post("ok", { json: {}, timeout: 5000 }),
    ).resolves.toEqual({ data: { events_received: 1 } })
  })
})
