import { CHANNEL_FLOW_POLICIES } from "@chatbotx.io/flow-config"
import type { TextFormatStyle } from "@chatbotx.io/utils/text-formatting"
import { describe, expect, test } from "vitest"
import { formatTelegramText } from "../src/lib/format-text"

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

const policy = CHANNEL_FLOW_POLICIES.telegram.textFormatting

describe("telegram textFormatting policy agrees with its renderer", () => {
  test.each(
    policy?.styles ?? [],
  )("declared style %s is converted to HTML", (style) => {
    const result = formatTelegramText(SAMPLES[style])

    expect(result.parseMode).toBe("HTML")
    expect(result.text).not.toBe(SAMPLES[style])
  })
})
