import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"

const STALL_TIMEOUT_MS = 300
const DEADLINE_SLACK_MS = 2000

let server: Server
const openSockets = new Set<{ destroy: () => void }>()

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url?.includes("/stalled/")) {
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
  const address = server.address()
  if (!address || typeof address === "string") {
    throw new Error("The test server has no port")
  }
  vi.doMock("../src/constants", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../src/constants")>()),
    API_URL: `http://127.0.0.1:${(address satisfies AddressInfo).port}`,
  }))
})

afterAll(async () => {
  for (const socket of openSockets) {
    socket.destroy()
  }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  vi.doUnmock("../src/constants")
})

const event = {
  eventType: "lead" as const,
  occurredAt: new Date("2026-12-01T10:00:00Z"),
  sourceEventId: "source-1",
  ctwaClid: "clid-1",
  wabaId: "waba-1",
}

describe("WhatsApp conversions send deadline", () => {
  test("a body that stalls after the headers rejects within the deadline as outcome-unknown", async () => {
    const { classifySendFailure, sendConversionEvent } = await import(
      "../src/api/conversions"
    )
    const startedAt = Date.now()

    const error = await sendConversionEvent({
      datasetId: "stalled",
      accessToken: "token",
      event,
      timeoutMs: STALL_TIMEOUT_MS,
    }).catch((caught: unknown) => caught)

    expect(Date.now() - startedAt).toBeLessThan(
      STALL_TIMEOUT_MS + DEADLINE_SLACK_MS,
    )
    expect(classifySendFailure(error)).toBe("unknown")
  })

  test("a complete response within the deadline resolves", async () => {
    const { sendConversionEvent } = await import("../src/api/conversions")

    await expect(
      sendConversionEvent({
        datasetId: "ok",
        accessToken: "token",
        event,
        timeoutMs: 5000,
      }),
    ).resolves.toBeUndefined()
  })
})
