import { AiPlatformAdmissionError } from "@chatbotx.io/business/ai-platform-credential"
import { AISpeechToTextDefaultFn } from "@chatbotx.io/flow-config"
import { RetryError } from "ai"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  aiFindBy: vi.fn(),
  downloadWithByteLimit: vi.fn(),
  readCustomFieldValue: vi.fn(),
  admissionOpen: false,
  env: {
    HEAVY_JOB_WAIT_TIMEOUT_MS: 120_000,
    HEAVY_MAX_AUDIO_BYTES: 25 * 1024 * 1024,
    MUSE_TRANSCRIBE_MAX_AUDIO_BYTES: 32 * 1024 * 1024 - 64 * 1024,
    MUSE_TRANSCRIBE_TIMEOUT_MS: 540_000,
  },
}))

vi.mock("@chatbotx.io/business/ai-platform-credential", async (original) => {
  const actual =
    await original<
      typeof import("@chatbotx.io/business/ai-platform-credential")
    >()
  return {
    ...actual,
    admitPlatformCall: () => {
      if (!mocks.admissionOpen) {
        throw new actual.AiPlatformAdmissionError("notConfigured")
      }
    },
  }
})
vi.mock("@chatbotx.io/ai", () => ({ aiTimeouts: { aiTotal: 120_000 } }))
vi.mock("@chatbotx.io/ai/server", async (original) => ({
  ...(await original<typeof import("@chatbotx.io/ai/server")>()),
  aiIntegrationService: { findBy: mocks.aiFindBy },
}))
vi.mock("../src/env", () => ({ env: mocks.env }))
vi.mock("../src/integration/utils/contact", () => ({
  readCustomFieldValue: mocks.readCustomFieldValue,
}))
vi.mock("../src/heavy/handlers/bounded-download", () => ({
  downloadWithByteLimit: mocks.downloadWithByteLimit,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

const { speechToTextOutput } = await import(
  "../src/heavy/handlers/speech-to-text"
)
const { isExpectedHeavyStepError, isRetryableHeavyError } = await import(
  "../src/heavy/handlers/errors"
)

function makeWav(): Buffer {
  const dataBytes = 3200
  const wav = Buffer.alloc(44 + dataBytes)
  wav.write("RIFF", 0, "ascii")
  wav.writeUInt32LE(36 + dataBytes, 4)
  wav.write("WAVE", 8, "ascii")
  wav.write("fmt ", 12, "ascii")
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16_000, 24)
  wav.writeUInt32LE(32_000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write("data", 36, "ascii")
  wav.writeUInt32LE(dataBytes, 40)
  return wav
}

const platformMuse = {
  id: "int-muse",
  workspaceId: "ws-1",
  auth: { authType: "platformManaged" },
  credentialSource: "platform",
  platformGrant: {
    credentialKind: "agent",
    admissionKind: "llm",
    workspaceId: "ws-1",
    ownerId: "owner-1",
    provider: "muse",
    apiKey: "platform-muse",
  },
}

const fetchMock = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  mocks.admissionOpen = false
  mocks.aiFindBy.mockResolvedValue(platformMuse)
  mocks.readCustomFieldValue.mockResolvedValue("https://cdn/audio.wav")
  mocks.downloadWithByteLimit.mockResolvedValue({ buffer: makeWav() })
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe("heavy steps on a rejected platform key", () => {
  test("admission errors are expected and never retried, however wrapped", () => {
    const admission = new AiPlatformAdmissionError("disabled")
    const wrapped = new RetryError({
      message: "x",
      reason: "maxRetriesExceeded",
      errors: [admission],
    })
    for (const error of [
      admission,
      wrapped,
      new Error("x", { cause: admission }),
    ]) {
      expect(isRetryableHeavyError(error)).toBe(false)
      expect(isExpectedHeavyStepError(error)).toBe(true)
    }
    expect(isRetryableHeavyError(new Error("network"))).toBe(true)
  })

  test("Muse speech-to-text: no request leaves and the job is not retried", async () => {
    const error = await speechToTextOutput({
      contactInbox: { id: "ci-1" },
      conversation: { id: "conv-1", workspaceId: "ws-1", contactId: "c-1" },
      sessionId: "heavy-job-1",
      step: AISpeechToTextDefaultFn({
        provider: "muse",
        inputFieldId: "in",
        outputFieldId: "out",
      }),
    } as never).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(AiPlatformAdmissionError)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(isRetryableHeavyError(error)).toBe(false)
  })
})
