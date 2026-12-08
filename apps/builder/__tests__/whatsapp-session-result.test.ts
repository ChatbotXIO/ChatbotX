import { beforeEach, expect, test, vi } from "vitest"
import { z } from "zod"

const m = vi.hoisted(() => ({ find: vi.fn(), user: vi.fn() }))
vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business", () => ({
  connectSessionService: { findRecentResultForActor: m.find },
}))
vi.mock("@/lib/auth/utils", () => ({ getCurrentUserId: m.user }))
vi.mock("@/lib/log", () => ({ logger: { warn: vi.fn() } }))
vi.mock("@/lib/workspace/create-first-workspace", () => ({
  CREATE_CHANNEL_ERROR_MESSAGE_KEYS: { trialExpired: "trial-expired-key" },
  isCreateChannelErrorCode: (value: unknown) => value === "trialExpired",
}))

const { loadWhatsappSessionResult } = await import(
  "@/features/integration-whatsapp/libs/session-result"
)

const schema = z.object({ ok: z.literal(true) })
const load = (sessionId: string | undefined = "42") =>
  loadWhatsappSessionResult({
    sessionId,
    workspaceId: "1",
    purpose: "capi",
    schema,
  })

beforeEach(() => {
  vi.clearAllMocks()
  m.user.mockResolvedValue("7")
})

test("looks the session up only for the current user, workspace and flow", async () => {
  m.find.mockResolvedValue({
    status: "completed",
    providerResult: { ok: true },
    returnUrl: "/back",
  })
  expect(await load()).toEqual({
    status: "completed",
    result: { ok: true },
    returnUrl: "/back",
  })
  expect(m.find).toHaveBeenCalledWith({
    id: "42",
    workspaceId: "1",
    actorUserId: "7",
    provider: "whatsapp",
    purpose: "capi",
  })
})

test.each([
  ["no session parameter", undefined, "7", undefined],
  ["no signed-in user", "42", null, undefined],
  ["no matching session", "42", "7", undefined],
  ["a session still in progress", "42", "7", { status: "authorized" }],
])("restores nothing with %s", async (_name, sessionId, userId, session) => {
  m.user.mockResolvedValue(userId)
  m.find.mockResolvedValue(session)
  expect(await load(sessionId)).toBeUndefined()
})

test.each([
  ["an invalid stored result", "completed", { ok: false }, "failed", null],
  ["a completed session without a result", "completed", null, "failed", null],
  ["an expired session", "expired", null, "failed", null],
  ["a cancelled session", "cancelled", null, "cancelled", null],
  [
    "a failed session with its result",
    "failed",
    { ok: true },
    "failed",
    { ok: true },
  ],
])("reads %s", async (_name, status, providerResult, expected, result) => {
  m.find.mockResolvedValue({
    id: "42",
    status,
    providerResult,
    returnUrl: "/back",
  })
  expect(await load()).toEqual({ status: expected, result, returnUrl: "/back" })
})

test("reads a stored failure message apart from the flow's result", async () => {
  m.find.mockResolvedValue({
    id: "42",
    status: "failed",
    providerResult: { error: "phone mismatch" },
    returnUrl: "/back",
  })
  expect(await load()).toEqual({
    status: "failed",
    result: null,
    returnUrl: "/back",
    errorMessage: "phone mismatch",
  })
})

test("reads a known start error as failed without a session lookup", async () => {
  const restored = await loadWhatsappSessionResult({
    sessionId: undefined,
    startError: "trialExpired",
    workspaceId: "1",
    purpose: "capi",
    schema,
  })
  expect(restored).toEqual({
    status: "failed",
    result: null,
    returnUrl: "",
    startErrorKey: "trial-expired-key",
  })
  expect(m.find).not.toHaveBeenCalled()
})

test("ignores an unknown start error", async () => {
  expect(
    await loadWhatsappSessionResult({
      sessionId: undefined,
      startError: "<script>",
      workspaceId: "1",
      purpose: "capi",
      schema,
    }),
  ).toBeUndefined()
})
