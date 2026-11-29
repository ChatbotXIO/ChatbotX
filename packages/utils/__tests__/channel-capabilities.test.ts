import { describe, expect, test } from "vitest"
import { CHANNEL_CAPABILITIES, channelTypes } from "../src/channel"

describe("voice channel type", () => {
  test("is a channel type and is not a calling (WhatsApp-style) channel", () => {
    expect(channelTypes.options).toContain("voice")
    expect(CHANNEL_CAPABILITIES.voice.callable).toBe(false)
  })

  test("is creatable and manageable without a platform credential", () => {
    expect(CHANNEL_CAPABILITIES.voice).toMatchObject({
      creatable: true,
      manageable: true,
      requiresCredential: false,
    })
  })
})
