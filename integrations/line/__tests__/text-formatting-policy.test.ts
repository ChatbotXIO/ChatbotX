import { CHANNEL_FLOW_POLICIES } from "@chatbotx.io/flow-config"
import type { TextFormatStyle } from "@chatbotx.io/utils/text-formatting"
import { describe, expect, test } from "vitest"
import { formatLineText } from "../src/lib/format-text"

const SAMPLES: Record<TextFormatStyle, string> = {
  bold: "*a*",
  italic: "_a_",
  strikethrough: "~a~",
  inlineCode: "`a`",
  monospace: "```\na\n```",
  quote: "> a",
  bulletList: "- a",
  numberedList: "1. a",
}

const policy = CHANNEL_FLOW_POLICIES.line.textFormatting

describe("line textFormatting policy agrees with its renderer", () => {
  test.each(policy?.styles ?? [])("declared style %s is converted", (style) => {
    expect(formatLineText(SAMPLES[style])).not.toBe(SAMPLES[style])
  })

  test.each(
    policy?.removedStyles ?? [],
  )("removed style %s keeps only its text", (style) => {
    expect(formatLineText(SAMPLES[style])).toBe("a")
  })

  test.each(
    (Object.keys(SAMPLES) as TextFormatStyle[]).filter(
      (style) =>
        !(
          policy?.styles.includes(style) ||
          policy?.removedStyles.includes(style)
        ),
    ),
  )("any other style %s is sent as typed", (style) => {
    expect(formatLineText(SAMPLES[style])).toBe(SAMPLES[style])
  })
})
