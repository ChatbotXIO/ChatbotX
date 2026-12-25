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
    take: vi.fn((key: string) => {
      const value = redis.get(key) ?? null
      redis.delete(key)
      return Promise.resolve(value)
    }),
  },
}))

const { tiktokPersonalQrSessionStore: store } = await import(
  "../src/integration-tiktok-personal/qr-session"
)

const inMs = (ms: number) => new Date(Date.now() + ms).toISOString()

const createScanned = async (deadlineMs: number) => {
  const session = await store.create({ workspaceId: "w1", userId: "u1" })
  await store.update(session.id, {
    status: "scanned",
    qrImage: null,
    qrExpiresAt: inMs(deadlineMs),
  })
  return session
}

beforeEach(() => {
  redis.clear()
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"))
})

afterEach(() => {
  vi.useRealTimers()
})

describe("tiktokPersonalQrSessionStore.get", () => {
  test("ends a login that never got a QR as failed/qrNotReady", async () => {
    const session = await store.create({ workspaceId: "w1", userId: "u1" })
    vi.advanceTimersByTime(91_000)

    expect(
      await store.get({ id: session.id, workspaceId: "w1" }),
    ).toMatchObject({ status: "failed", errorCode: "qrNotReady" })
  })

  test("keeps a scan waiting for the phone while its deadline runs", async () => {
    const session = await createScanned(180_000)
    vi.advanceTimersByTime(170_000)

    expect(
      (await store.get({ id: session.id, workspaceId: "w1" }))?.status,
    ).toBe("scanned")
    expect(await store.isCancelRequested(session.id)).toBe(false)
  })

  test("ends a scan its worker left behind as expired and asks it to stop", async () => {
    const session = await createScanned(180_000)
    vi.advanceTimersByTime(180_000 + 31_000)

    expect(
      (await store.get({ id: session.id, workspaceId: "w1" }))?.status,
    ).toBe("expired")
    expect(await store.isCancelRequested(session.id)).toBe(true)
    expect((await store.getById(session.id))?.status).toBe("expired")
  })

  test("ends a QR no worker refreshed as expired", async () => {
    const session = await store.create({ workspaceId: "w1", userId: "u1" })
    await store.update(session.id, {
      status: "qr",
      qrImage: "png",
      qrExpiresAt: inMs(60_000),
    })
    vi.advanceTimersByTime(60_000 + 31_000)

    expect(
      await store.get({ id: session.id, workspaceId: "w1" }),
    ).toMatchObject({ status: "expired", qrImage: null })
  })

  test("does not touch a login that already connected", async () => {
    const session = await createScanned(180_000)
    await store.update(session.id, { status: "connected", inboxId: "i1" })
    vi.advanceTimersByTime(600_000)

    expect(
      (await store.get({ id: session.id, workspaceId: "w1" }))?.status,
    ).toBe("connected")
  })
})

describe("tiktokPersonalQrSessionStore.create", () => {
  test("encrypts the proxies for the login's own id", async () => {
    const encryptProxy = vi.fn((loginId: string) =>
      Promise.resolve({ sealedFor: loginId }),
    )
    const session = await store.create({
      workspaceId: "w1",
      userId: "u1",
      encryptProxy,
    })

    expect(encryptProxy).toHaveBeenCalledWith(session.id)
    expect((await store.getById(session.id))?.proxy).toEqual({
      sealedFor: session.id,
    })
  })

  test("keeps no proxy for a re-scan, which reads the account's own", async () => {
    const session = await store.create({
      workspaceId: "w1",
      userId: "u1",
      rescanAccountId: "acc-1",
    })

    const stored = await store.getById(session.id)
    expect(stored?.proxy).toBeNull()
    expect(stored?.rescanAccountId).toBe("acc-1")
  })
})

describe("tiktokPersonalQrSessionStore verify commands", () => {
  const verifying = async () => {
    const session = await store.create({ workspaceId: "w1", userId: "u1" })
    await store.update(session.id, {
      status: "verify",
      qrExpiresAt: inMs(600_000),
      verify: {
        methods: [
          { index: 0, kind: "email", label: "Email", hint: "a***@x.com" },
        ],
        step: null,
        error: { reason: "timeout", detail: null },
        pending: false,
      },
    })
    return session
  }

  test("hands one step to the worker, once, and marks the check busy", async () => {
    const session = await verifying()
    const updated = await store.sendVerifyCommand(session.id, {
      action: "choose",
      method: 0,
    })
    expect(updated?.verify).toMatchObject({ pending: true, error: null })

    expect(await store.takeVerifyCommand(session.id)).toEqual({
      action: "choose",
      method: 0,
    })
    expect(await store.takeVerifyCommand(session.id)).toBeNull()
  })

  test("sends nothing to a login that is not verifying", async () => {
    const session = await store.create({ workspaceId: "w1", userId: "u1" })
    await store.sendVerifyCommand(session.id, { action: "back" })
    expect(await store.takeVerifyCommand(session.id)).toBeNull()
  })

  test("ends a check its worker left behind as expired", async () => {
    const session = await verifying()
    vi.advanceTimersByTime(600_000 + 31_000)
    expect(
      (await store.get({ id: session.id, workspaceId: "w1" }))?.status,
    ).toBe("expired")
  })
})
