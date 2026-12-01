// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const redis = vi.hoisted(() => new Map<string, unknown>())

vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    get: vi.fn((key: string) => Promise.resolve(redis.get(key) ?? null)),
    put: vi.fn((key: string, value: unknown) => {
      redis.set(key, JSON.parse(JSON.stringify(value)))
      return Promise.resolve()
    }),
    exists: vi.fn((key: string) => Promise.resolve(redis.has(key))),
  },
}))

const { zaloPersonalQrSessionStore } = await import(
  "../src/integration-zalo-personal/qr-session"
)

beforeEach(() => {
  redis.clear()
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"))
})

afterEach(() => {
  vi.useRealTimers()
})

describe("zaloPersonalQrSessionStore.get", () => {
  test("keeps a fresh pending login pending", async () => {
    const session = await zaloPersonalQrSessionStore.create({
      workspaceId: "w1",
      userId: "u1",
    })
    vi.advanceTimersByTime(30_000)

    const read = await zaloPersonalQrSessionStore.get({
      id: session.id,
      workspaceId: "w1",
    })

    expect(read?.status).toBe("pending")
    expect(await zaloPersonalQrSessionStore.isCancelRequested(session.id)).toBe(
      false,
    )
  })

  test("ends a login that never got a QR as failed/qrNotReady and asks the worker to stop", async () => {
    const session = await zaloPersonalQrSessionStore.create({
      workspaceId: "w1",
      userId: "u1",
    })
    vi.advanceTimersByTime(61_000)

    const read = await zaloPersonalQrSessionStore.get({
      id: session.id,
      workspaceId: "w1",
    })

    expect(read).toMatchObject({ status: "failed", errorCode: "qrNotReady" })
    expect(await zaloPersonalQrSessionStore.isCancelRequested(session.id)).toBe(
      true,
    )
    // The worker reading it afterwards sees the outcome too.
    expect((await zaloPersonalQrSessionStore.getById(session.id))?.status).toBe(
      "failed",
    )
  })

  test("leaves a login that already shows a QR alone", async () => {
    const session = await zaloPersonalQrSessionStore.create({
      workspaceId: "w1",
      userId: "u1",
    })
    await zaloPersonalQrSessionStore.update(session.id, {
      status: "qr",
      qrImage: "png",
    })
    vi.advanceTimersByTime(61_000)

    const read = await zaloPersonalQrSessionStore.get({
      id: session.id,
      workspaceId: "w1",
    })

    expect(read?.status).toBe("qr")
  })

  test("hides another workspace's login", async () => {
    const session = await zaloPersonalQrSessionStore.create({
      workspaceId: "w1",
      userId: "u1",
    })

    expect(
      await zaloPersonalQrSessionStore.get({
        id: session.id,
        workspaceId: "w2",
      }),
    ).toBeNull()
  })
})
