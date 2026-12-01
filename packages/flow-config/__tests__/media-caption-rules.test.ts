import { describe, expect, test } from "vitest"
import { resolveStepValidator } from "../src/channel-rules/channel-validator"
import {
  resolveMediaCaptionLimit,
  SEND_CAPTION_MAX,
  supportsMediaNote,
} from "../src/channel-rules/media-caption-rules"
import {
  sendAudioValidator,
  sendImageValidator,
  sendVideoValidator,
} from "../src/channel-rules/media-step-validators"
import { CHANNEL_FLOW_POLICIES } from "../src/channel-rules/policies"
import { sendImageStepSchema } from "../src/steps/send-image"
import { flowValidationCodes } from "../src/validation-codes"

const mediaStep = (stepType: string, extra: Record<string, unknown> = {}) => ({
  id: "1",
  stepType,
  mode: "file" as const,
  url: "https://example.com/a.bin",
  buttons: [],
  ...extra,
})

const issuesOf = (
  validator: Parameters<typeof resolveStepValidator>[0],
  channel: string,
  step: unknown,
) => {
  const result = resolveStepValidator(validator, channel).safeParse(step)
  return result.success
    ? []
    : result.error.issues.map((issue) => ({
        message: issue.message,
        path: issue.path,
      }))
}

describe("media caption policy", () => {
  test("only Telegram declares a caption limit today", () => {
    const declaring = Object.entries(CHANNEL_FLOW_POLICIES)
      .filter(([, policy]) => policy.limits.caption !== undefined)
      .map(([channel]) => channel)
    expect(declaring).toEqual(["telegram"])
    expect(resolveMediaCaptionLimit("telegram")).toBe(1024)
    expect(SEND_CAPTION_MAX).toBe(1024)
  })

  test("an unknown channel falls back to omnichannel, which has no caption", () => {
    expect(resolveMediaCaptionLimit("nope")).toBeUndefined()
    expect(resolveMediaCaptionLimit(null)).toBeUndefined()
  })

  test("Telegram can send audio and video as notes, nothing else", () => {
    expect(supportsMediaNote("telegram", "sendAudio")).toBe(true)
    expect(supportsMediaNote("telegram", "sendVideo")).toBe(true)
    expect(supportsMediaNote("telegram", "sendImage")).toBe(false)
    expect(supportsMediaNote("messenger", "sendAudio")).toBe(false)
    expect(supportsMediaNote("omnichannel", "sendVideo")).toBe(false)
  })
})

describe("media step publish rules", () => {
  test("a caption that fits Telegram publishes", () => {
    expect(
      issuesOf(
        sendImageValidator,
        "telegram",
        mediaStep("sendImage", { caption: "Hello {{first_name}}" }),
      ),
    ).toEqual([])
  })

  test("a caption on a channel without captions is refused", () => {
    expect(
      issuesOf(
        sendVideoValidator,
        "messenger",
        mediaStep("sendVideo", { caption: "Hi" }),
      ),
    ).toEqual([
      {
        message: flowValidationCodes.mediaCaptionUnsupported,
        path: ["caption"],
      },
    ])
    expect(
      issuesOf(
        sendImageValidator,
        "omnichannel",
        mediaStep("sendImage", { caption: "Hi" }),
      ),
    ).toEqual([
      {
        message: flowValidationCodes.mediaCaptionUnsupported,
        path: ["caption"],
      },
    ])
  })

  test("a blank caption counts as none on every channel", () => {
    expect(
      issuesOf(
        sendImageValidator,
        "messenger",
        mediaStep("sendImage", { caption: "   " }),
      ),
    ).toEqual([])
  })

  test("a caption over the widest limit is refused by the step schema", () => {
    const result = sendImageStepSchema.safeParse(
      mediaStep("sendImage", { caption: "a".repeat(SEND_CAPTION_MAX + 1) }),
    )
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe(
      flowValidationCodes.mediaCaptionTooLongForChannel,
    )
  })

  test("asNote is refused where the channel has no notes", () => {
    expect(
      issuesOf(
        sendAudioValidator,
        "whatsapp",
        mediaStep("sendAudio", { asNote: true }),
      ),
    ).toEqual([
      { message: flowValidationCodes.mediaNoteUnsupported, path: ["asNote"] },
    ])
    expect(
      issuesOf(
        sendAudioValidator,
        "telegram",
        mediaStep("sendAudio", { asNote: true }),
      ),
    ).toEqual([])
    expect(
      issuesOf(
        sendVideoValidator,
        "telegram",
        mediaStep("sendVideo", { asNote: true, caption: "Hi" }),
      ),
    ).toEqual([])
  })

  test("stored steps without the new fields still validate", () => {
    for (const [validator, stepType] of [
      [sendImageValidator, "sendImage"],
      [sendVideoValidator, "sendVideo"],
      [sendAudioValidator, "sendAudio"],
    ] as const) {
      expect(issuesOf(validator, "telegram", mediaStep(stepType))).toEqual([])
      expect(issuesOf(validator, "messenger", mediaStep(stepType))).toEqual([])
    }
  })
})
