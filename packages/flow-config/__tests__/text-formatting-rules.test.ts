import { channelTypes } from "@chatbotx.io/utils/channel"
import { textFormatStyles } from "@chatbotx.io/utils/text-formatting"
import { describe, expect, test } from "vitest"
import {
  previewTextFormatting,
  resolveTextFormatting,
} from "../src/channel-rules/text-formatting-rules"

describe("resolveTextFormatting", () => {
  test("a channel with support resolves to single with its support", () => {
    expect(resolveTextFormatting("messenger")).toEqual({
      kind: "single",
      support: {
        delivery: "native",
        nestsStyles: false,
        styles: ["bold", "italic", "strikethrough"],
        removedStyles: ["inlineCode", "monospace", "quote"],
      },
    })
  })

  test("a channel without support resolves to single null", () => {
    expect(resolveTextFormatting("tiktok")).toEqual({
      kind: "single",
      support: null,
    })
    expect(resolveTextFormatting("api")).toEqual({
      kind: "single",
      support: null,
    })
  })

  test.each([
    ["omnichannel", "omnichannel"],
    ["an unknown channel", "legacy-channel"],
    ["null", null],
    ["undefined", undefined],
  ])("%s resolves to mixed", (_label, channel) => {
    expect(resolveTextFormatting(channel)).toEqual({ kind: "mixed" })
  })
})

describe("previewTextFormatting", () => {
  test("a channel shows exactly what it renders and removes", () => {
    expect(previewTextFormatting("messenger")).toEqual({
      styles: ["bold", "italic", "strikethrough"],
      removedStyles: ["inlineCode", "monospace", "quote"],
      nestsStyles: false,
    })
    expect(previewTextFormatting("webchat")).toEqual({
      styles: textFormatStyles.options,
      removedStyles: [],
      nestsStyles: true,
    })
  })

  test("a channel without support shows the text as typed", () => {
    expect(previewTextFormatting("tiktok")).toEqual({
      styles: [],
      removedStyles: [],
      nestsStyles: true,
    })
  })

  test.each([
    ["omnichannel", channelTypes.enum.omnichannel],
    ["an unknown channel", "legacy-channel"],
    ["null", null],
    ["undefined", undefined],
  ])("%s shows only the styles every formatting channel renders", (_label, channel) => {
    expect(previewTextFormatting(channel)).toEqual({
      styles: ["bold", "italic"],
      removedStyles: [],
      nestsStyles: false,
    })
  })
})
