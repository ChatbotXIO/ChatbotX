import { describe, expect, test } from "vitest"
import {
  formatMetaMessageText,
  META_TEXT_RULES,
} from "../src/meta-text-formatting"
import { formatTextWithRules } from "../src/text-formatting"

const formatText = (text: string): string =>
  formatTextWithRules(text, META_TEXT_RULES)

describe("META_TEXT_RULES: formatted text", () => {
  test("keeps bold", () => {
    expect(formatText("*bold text*")).toBe("*bold text*")
  })

  test("keeps italic", () => {
    expect(formatText("_italic text_")).toBe("_italic text_")
  })

  test("keeps markers inside code as text, so the app does not format them", () => {
    expect(formatText("```\nKhối code *không đậm*\n```")).toBe(
      "\nKhối code \u2217không đậm\u2217\n",
    )
    expect(formatText("`a_b_c ~x~`")).toBe("a\u02CDb\u02CDc \u223Cx\u223C")
  })

  test("never changes a variable, URL or email inside code", () => {
    expect(formatText("`{{first_name}} https://a.io/x_y a_b@c.io *x*`")).toBe(
      "{{first_name}} https://a.io/x_y a_b@c.io \u2217x\u2217",
    )
  })

  test("leaves markers outside code untouched", () => {
    expect(formatText("*đậm* `code`")).toBe("*đậm* code")
  })

  test("never sends an empty body for a lone quote prefix", () => {
    expect(formatText("> ")).toBe("> ")
  })

  test("strips code backticks", () => {
    expect(formatText("`code`")).toBe("code")
  })

  test("strips code and keeps strikethrough, which the app renders", () => {
    expect(formatText("`code` ~strike~")).toBe("code ~strike~")
  })

  test("keeps bullet list markers", () => {
    expect(formatText("- first item\n- second item *now*")).toBe(
      "- first item\n- second item *now*",
    )
  })

  test("keeps ordered list markers with numbering", () => {
    expect(formatText("1. first step\n2. second `step`")).toBe(
      "1. first step\n2. second step",
    )
  })

  test("preserves single and multiple line breaks around formatting", () => {
    expect(formatText("*Line 1*\nLine 2\n\n\n\nLine 3")).toBe(
      "*Line 1*\nLine 2\n\n\n\nLine 3",
    )
  })

  test("renders a fence as plain content", () => {
    expect(formatText("```\ncode here\n```").trim()).toBe("code here")
  })

  test("renders a fence on one line as plain content", () => {
    expect(formatText("```code here```")).toBe("code here")
  })

  test("removes the quote prefix and keeps the quoted text", () => {
    expect(formatText("> quoted *text*\nafter")).toBe("quoted *text*\nafter")
  })

  test("does not strip the quote prefix from a line that only looks like one", () => {
    expect(formatText("a > b")).toBe("a > b")
  })

  test("handles emoji in a fence", () => {
    expect(formatText("```first line\n🌐 second line```")).toBe(
      "first line\n🌐 second line",
    )
  })
})

describe("META_TEXT_RULES: text that must not change", () => {
  test.each([
    ["empty", ""],
    ["plain", "Hello there"],
    ["CRLF line breaks", "a\r\nb\r\n"],
    ["private-use character", "ab"],
    ["variables", "Hi {{first_name}}, order {{order.id}}"],
    ["variables with underscores", "{{first_name_x}} and {{b_c_d}}"],
    ["snake_case", "use snake_case_name here"],
    ["URL with underscores", "https://example.com/a_b_c/d_e?x=y_z_w"],
    ["arithmetic", "2*3*4"],
    ["unmatched markers", "*open and _open and `open"],
    ["list prefixes only", "- a\n* b\n1. c"],
    ["a tilde pair", "~strike~"],
  ])("%s is returned unchanged", (_name, text) => {
    expect(formatText(text)).toBe(text)
  })

  test("formats around a variable without touching it", () => {
    expect(formatText("*Hi {{first_name}}* and `{{code}}`")).toBe(
      "*Hi {{first_name}}* and {{code}}",
    )
  })
})

describe("formatMetaMessageText", () => {
  test("renders the text and keeps the other fields", () => {
    expect(
      formatMetaMessageText({ text: "`a`", quick_replies: [{ title: "`b`" }] }),
    ).toEqual({ text: "a", quick_replies: [{ title: "`b`" }] })
  })

  test("renders a button template body but not its button titles", () => {
    const message = {
      attachment: {
        payload: {
          template_type: "button",
          text: "`a`",
          buttons: [{ title: "`b`" }],
        },
      },
    }

    expect(formatMetaMessageText(message)).toEqual({
      attachment: {
        payload: {
          template_type: "button",
          text: "a",
          buttons: [{ title: "`b`" }],
        },
      },
    })
  })

  test("leaves the text of another template type alone", () => {
    const message = {
      attachment: { payload: { template_type: "generic", text: "`a`" } },
    }

    expect(formatMetaMessageText(message)).toEqual(message)
  })

  test("leaves a message without text alone", () => {
    expect(formatMetaMessageText({})).toEqual({})
  })
})
