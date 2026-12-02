import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  env: { PLATFORM_AI_PROVIDERS_ENABLED: true },
}))

vi.mock("../src/keys", () => ({ keys: () => mocks.env }))

const { admitPlatformCall, registerPlatformAdmissionHandler } = await import(
  "../src/ai-platform-credential/admission"
)
const { AiPlatformAdmissionError, isAiPlatformAdmissionError } = await import(
  "../src/ai-platform-credential/types"
)

const grant = {
  credentialKind: "agent",
  admissionKind: "llm",
  workspaceId: "ws-1",
  ownerId: "owner-1",
  credentialScope: "platform",
  credentialId: "cred-1",
  credentialOwnerId: "owner-1",
  isTenantWorkspace: false,
  provider: "openai",
  apiKey: "sk",
} as const

const call = { model: "gpt-5", capability: "chat" } as const

const handle = {
  requestId: "req-1",
  settle: () => Promise.resolve(),
  release: () => Promise.resolve(),
}

beforeEach(() => {
  mocks.env.PLATFORM_AI_PROVIDERS_ENABLED = true
})

describe("admitPlatformCall", () => {
  test("fails closed while no handler is registered", async () => {
    await expect(admitPlatformCall(grant, call)).rejects.toMatchObject({
      reason: "notConfigured",
      retryable: false,
    })
  })

  test("hands the grant and call to the registered handler and returns its handle", async () => {
    const handler = vi.fn(() => Promise.resolve(handle))
    registerPlatformAdmissionHandler(handler)
    await expect(admitPlatformCall(grant, call)).resolves.toBe(handle)
    expect(handler).toHaveBeenCalledWith(grant, call)
  })

  test("the kill-switch refuses before the handler runs", async () => {
    const handler = vi.fn(() => Promise.resolve(handle))
    registerPlatformAdmissionHandler(handler)
    mocks.env.PLATFORM_AI_PROVIDERS_ENABLED = false
    const error = await admitPlatformCall(grant, call).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(AiPlatformAdmissionError)
    expect(handler).not.toHaveBeenCalled()
  })

  test("the runtime-only reasons are admission errors, never retried", () => {
    for (const reason of ["modelNotEnabled", "quotaExceeded"] as const) {
      const error = new AiPlatformAdmissionError(reason)
      expect(error.retryable).toBe(false)
      expect(isAiPlatformAdmissionError(error)).toBe(true)
      // A copy that crossed a module boundary is recognized by name + reason.
      const foreign = Object.assign(new Error("x"), {
        name: "AiPlatformAdmissionError",
        reason,
      })
      expect(isAiPlatformAdmissionError(foreign)).toBe(true)
    }
  })

  test("a handler rejecting later (async) propagates", async () => {
    registerPlatformAdmissionHandler(
      () =>
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new AiPlatformAdmissionError("quotaExceeded")),
            0,
          ),
        ),
    )
    await expect(admitPlatformCall(grant, call)).rejects.toMatchObject({
      reason: "quotaExceeded",
    })
  })
})
