import { CHANNEL_FLOW_POLICIES } from "@chatbotx.io/flow-config"
import { META_TEXT_RULES } from "@chatbotx.io/utils/meta-text-formatting"
import {
  formatTextWithRules,
  type TextFormatStyle,
} from "@chatbotx.io/utils/text-formatting"
import { describe, expect, test } from "vitest"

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

const formatText = (text: string): string =>
  formatTextWithRules(text, META_TEXT_RULES)

// Messenger and both Instagram logins share the one Meta renderer.
describe.each([
  "messenger",
  "instagram",
] as const)("%s textFormatting policy agrees with the Meta renderer", (channel) => {
  const policy = CHANNEL_FLOW_POLICIES[channel].textFormatting

  test.each(
    policy?.styles ?? [],
  )("declared style %s is sent as typed", (style) => {
    expect(formatText(SAMPLES[style])).toBe(SAMPLES[style])
  })

  test.each(
    policy?.removedStyles ?? [],
  )("removed style %s keeps only its text", (style) => {
    expect(formatText(SAMPLES[style]).trim()).toBe("a")
    expect(policy?.styles).not.toContain(style)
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
    expect(formatText(SAMPLES[style])).toBe(SAMPLES[style])
  })
})
