import type { TiktokPersonalVerifyCommand } from "@chatbotx.io/business"
import { TiktokVerifyStepError } from "@chatbotx.io/integration-tiktok-personal/runtime"
import { describe, expect, it, vi } from "vitest"
import { createTiktokQrVerifyHandler } from "../src/tiktok-personal/qr-verify"

const METHODS = [
  { index: 0, kind: "email" as const, label: "Email", hint: "a***@x.com" },
  { index: 1, kind: "password" as const, label: "Password", hint: null },
]

/** Runs the handler over `commands`, then ends the login; returns each state written. */
const run = async (
  commands: TiktokPersonalVerifyCommand[],
  verifier: Record<string, ReturnType<typeof vi.fn>>,
) => {
  const controller = new AbortController()
  const queue = [...commands]
  const updates: Record<string, unknown>[] = []
  const decryptValue = vi.fn(async () => "123456")
  const handler = createTiktokQrVerifyHandler("login-1", {
    store: {
      getById: vi.fn(),
      update: vi.fn((_id, patch) => {
        updates.push(patch)
        return Promise.resolve(null)
      }),
      takeVerifyCommand: vi.fn(() => {
        const next = queue.shift() ?? null
        if (!next && queue.length === 0) {
          controller.abort()
        }
        return Promise.resolve(next)
      }),
    },
    decryptValue,
    sleep: async () => undefined,
  })
  await handler({
    verifier: verifier as never,
    methods: METHODS,
    deadline: new Date("2026-12-23T10:00:00Z"),
    signal: controller.signal,
  })
  return { updates, decryptValue }
}

describe("TikTok personal QR identity check handler", () => {
  it("shows the methods, then carries out each step", async () => {
    const verifier = {
      choose: vi.fn(async () => ({ kind: "email", codeSent: true })),
      submit: vi.fn(async () => undefined),
      resend: vi.fn(),
      back: vi.fn(),
    }
    const { updates, decryptValue } = await run(
      [
        { action: "choose", method: 0 },
        { action: "submit", value: { sealed: true } },
      ],
      verifier,
    )

    expect(updates[0]).toMatchObject({
      status: "verify",
      qrImage: null,
      qrExpiresAt: "2026-12-23T10:00:00.000Z",
      verify: { methods: METHODS, step: null, pending: false },
    })
    expect(verifier.choose).toHaveBeenCalledWith(0)
    expect(updates[1]).toMatchObject({
      verify: {
        step: { method: 0, kind: "email", codeSent: true, accepted: false },
        pending: false,
        error: null,
      },
    })
    expect(decryptValue).toHaveBeenCalledWith("login-1", { sealed: true })
    expect(verifier.submit).toHaveBeenCalledWith("123456")
    expect(updates[2]).toMatchObject({
      verify: { step: { accepted: true }, pending: false },
    })
  })

  it("reports a step TikTok refused, and keeps going", async () => {
    const verifier = {
      choose: vi.fn(async () => ({ kind: "email", codeSent: true })),
      submit: vi
        .fn()
        .mockRejectedValueOnce(
          new TiktokVerifyStepError("rejected", "Incorrect code"),
        )
        .mockResolvedValueOnce(undefined),
      resend: vi.fn(),
      back: vi.fn(),
    }
    const { updates } = await run(
      [
        { action: "choose", method: 0 },
        { action: "submit", value: {} },
        { action: "submit", value: {} },
      ],
      verifier,
    )
    expect(updates[2]).toMatchObject({
      verify: {
        error: { reason: "rejected", detail: "Incorrect code" },
        pending: false,
        step: { accepted: false },
      },
    })
    expect(updates[3]).toMatchObject({
      verify: { error: null, step: { accepted: true } },
    })
  })

  it("turns an unexpected failure into pageChanged", async () => {
    const verifier = {
      choose: vi.fn(() => Promise.reject(new Error("CDP closed"))),
      submit: vi.fn(),
      resend: vi.fn(),
      back: vi.fn(),
    }
    const { updates } = await run([{ action: "choose", method: 1 }], verifier)
    expect(updates[1]).toMatchObject({
      verify: { error: { reason: "pageChanged" }, step: null },
    })
  })
})
