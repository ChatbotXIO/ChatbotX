import { describe, expect, test } from "vitest"
import { stripUnsupportedMediaFields } from "../src/chat/utils/strip-unsupported-media-fields"

const mediaStep = (stepType: string, extra: Record<string, unknown> = {}) =>
  ({
    id: "1",
    stepType,
    mode: "url",
    url: "https://example.com/a.bin",
    buttons: [],
    ...extra,
  }) as never

describe("stripUnsupportedMediaFields", () => {
  test("keeps a caption and a note on Telegram", () => {
    const step = mediaStep("sendVideo", { caption: "Hi", asNote: true })
    expect(stripUnsupportedMediaFields(step, "telegram")).toEqual(step)
  })

  test("drops a caption and a note on a channel without them", () => {
    expect(
      stripUnsupportedMediaFields(
        mediaStep("sendVideo", { caption: "Hi", asNote: true }),
        "messenger",
      ),
    ).toEqual(mediaStep("sendVideo"))
  })

  test("drops a blank caption and a false note everywhere", () => {
    expect(
      stripUnsupportedMediaFields(
        mediaStep("sendAudio", { asNote: false }),
        "telegram",
      ),
    ).toEqual(mediaStep("sendAudio"))
    expect(
      stripUnsupportedMediaFields(
        mediaStep("sendImage", { caption: " " }),
        "telegram",
      ),
    ).toEqual(mediaStep("sendImage"))
  })

  test("leaves other steps alone", () => {
    const step = {
      id: "1",
      stepType: "sendText",
      text: "x",
      buttons: [],
    } as never
    expect(stripUnsupportedMediaFields(step, "messenger")).toBe(step)
  })
})
