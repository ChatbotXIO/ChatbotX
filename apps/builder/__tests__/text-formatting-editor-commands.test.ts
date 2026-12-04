// @vitest-environment jsdom

import "./helpers/tiptap-jsdom-shims"
import {
  INLINE_FORMAT_SYNTAX,
  type InlineFormatStyle,
  inlineFormatStyles,
  type LineFormatStyle,
  lineFormatStyles,
  markerPairs,
  parseFormattedText,
} from "@chatbotx.io/utils/text-formatting"
import Mention from "@tiptap/extension-mention"
import { Editor, getTextSerializersFromSchema } from "@tiptap/react"
import { afterEach, describe, expect, test } from "vitest"
import emojiSuggestion from "@/components/tiptap/extensions/emoij/suggestion"
import { plainTextStarterKit } from "@/components/tiptap/extensions/plain-text-starter-kit"
import {
  applyTextFormat,
  getActiveTextFormatStyles,
  TextFormatting,
} from "@/components/tiptap/extensions/text-formatting"
import { textFormattingDecorationsKey } from "@/components/tiptap/extensions/text-formatting/decorations"
import { buildSourceMap } from "@/components/tiptap/extensions/text-formatting/source-map"
import {
  plainTextToParagraphHtmlWithVariableMentions,
  renderVariableMentionHTML,
  renderVariableMentionText,
} from "@/components/tiptap/extensions/variable-injection/mention"
import { configureFlowEditorEmoji } from "@/components/tiptap/fully-qualified-github-emojis"

const VARIABLES = [{ label: "First name", value: "first_name" }]
const editors: Editor[] = []

const makeEditor = (text: string): Editor => {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      plainTextStarterKit,
      Mention.configure({
        renderHTML: renderVariableMentionHTML,
        renderText: renderVariableMentionText,
      }),
      configureFlowEditorEmoji(emojiSuggestion),
      TextFormatting,
    ],
    parseOptions: { preserveWhitespace: "full" },
    content: plainTextToParagraphHtmlWithVariableMentions(text, VARIABLES),
  })
  editors.push(editor)
  return editor
}

const sourceOf = (editor: Editor) => editor.getText({ blockSeparator: "\n" })

const mapOf = (editor: Editor) =>
  buildSourceMap(editor.state.doc, getTextSerializersFromSchema(editor.schema))

/** Selects a range given in serialized-source offsets. */
const select = (editor: Editor, start: number, end = start) => {
  const map = mapOf(editor)
  editor.commands.setTextSelection({
    from: map.positionAt(start),
    to: map.positionAt(end),
  })
}

const selectedSource = (editor: Editor) => {
  const map = mapOf(editor)
  const { from, to } = editor.state.selection
  return [map.offsetAt(from), map.offsetAt(to)]
}

const keydown = (editor: Editor, init: KeyboardEventInit) =>
  editor.view.someProp("handleKeyDown", (handler) =>
    handler(editor.view, new KeyboardEvent("keydown", init)),
  ) ?? false

afterEach(() => {
  for (const editor of editors.splice(0)) {
    editor.destroy()
  }
})

describe("source map", () => {
  test.each([
    ["plain", "hello world"],
    ["paragraphs", "one\ntwo\nthree"],
    ["blank lines", "one\n\n\ntwo"],
    ["mention", "hi {{first_name}}, welcome"],
    ["ZWJ emoji and surrogate pairs", "a 👨‍👩‍👧 b 😀 c"],
    ["empty", ""],
  ])("serializes like getText: %s", (_name, text) => {
    const editor = makeEditor(text)

    expect(mapOf(editor).source).toBe(sourceOf(editor))
    expect(mapOf(editor).source).toBe(text)
  })

  test("serializes a hard break and an emoji atom like getText", () => {
    const editor = makeEditor("a")
    editor.commands.setTextSelection(2)
    editor.commands.setHardBreak()
    editor.commands.insertContent({ type: "emoji", attrs: { name: "smile" } })

    expect(mapOf(editor).source).toBe(sourceOf(editor))
    expect(mapOf(editor).source).toContain("\n")
  })

  test("round-trips every offset outside an atom through the document", () => {
    const editor = makeEditor("ab\n\nc 👨‍👩‍👧 {{first_name}} d")
    const map = mapOf(editor)

    for (let offset = 0; offset <= map.source.length; offset++) {
      if (!map.isInsideAtom(offset)) {
        expect(map.offsetAt(map.positionAt(offset))).toBe(offset)
      }
    }
  })

  test("snaps an offset inside a mention to one of its edges", () => {
    const editor = makeEditor("x {{first_name}} y")
    const map = mapOf(editor)
    const inside = map.source.indexOf("first_name")

    expect(map.isInsideAtom(inside)).toBe(true)
    expect(map.isInsideAtom(map.source.indexOf("{{"))).toBe(false)
    // Nearer the start snaps before the chip, nearer the end snaps after it.
    expect(map.positionAt(inside)).toBe(map.positionAt(2))
    expect(map.positionAt(inside + 9)).toBe(map.positionAt(16))
  })
})

describe("inline commands", () => {
  test("wraps the selection and keeps the content selected", () => {
    const editor = makeEditor("say hello now")
    select(editor, 4, 9)

    expect(applyTextFormat(editor, "bold")).toBe(true)

    expect(sourceOf(editor)).toBe("say *hello* now")
    expect(selectedSource(editor)).toEqual([5, 10])
  })

  test("unwraps when the selection is inside a pair of the same style", () => {
    const editor = makeEditor("say *hello* now")
    select(editor, 6, 9)

    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe("say hello now")
    expect(selectedSource(editor)).toEqual([5, 8])
  })

  test("unwraps with only a caret inside the pair", () => {
    const editor = makeEditor("say _hello_ now")
    select(editor, 7)

    applyTextFormat(editor, "italic")

    expect(sourceOf(editor)).toBe("say hello now")
  })

  test("wraps a different style inside an existing one", () => {
    const editor = makeEditor("say *hello* now")
    select(editor, 5, 10)

    applyTextFormat(editor, "italic")

    expect(sourceOf(editor)).toBe("say *_hello_* now")
  })

  test("trims whitespace at the selection edges before wrapping", () => {
    const editor = makeEditor("a  hello  b")
    select(editor, 1, 10)

    applyTextFormat(editor, "strikethrough")

    expect(sourceOf(editor)).toBe("a  ~hello~  b")
  })

  test("does nothing for a selection of only whitespace", () => {
    const editor = makeEditor("a   b")
    select(editor, 1, 4)

    expect(applyTextFormat(editor, "bold")).toBe(false)
    expect(sourceOf(editor)).toBe("a   b")
  })

  test("inserts an empty pair with the caret inside for an empty selection", () => {
    const editor = makeEditor("ab")
    select(editor, 1)

    applyTextFormat(editor, "inlineCode")

    expect(sourceOf(editor)).toBe("a``b")
    expect(selectedSource(editor)).toEqual([2, 2])
  })

  test("uses the style's own marker, including the triple fence", () => {
    const editor = makeEditor("code")
    select(editor, 0, 4)

    applyTextFormat(editor, "monospace")

    expect(sourceOf(editor)).toBe("```code```")
  })

  test("wraps each non-blank line of a multi-line selection separately", () => {
    const editor = makeEditor("a b\nc\n\n  d  ")
    select(editor, 0, sourceOf(editor).length)

    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe("*a b*\n*c*\n\n  *d*  ")
  })

  test("wraps a multi-line selection in one monospace fence", () => {
    const editor = makeEditor("  a\nb\n\nc  ")
    select(editor, 0, sourceOf(editor).length)

    applyTextFormat(editor, "monospace")

    expect(sourceOf(editor)).toBe("  ```a\nb\n\nc```  ")
    expect(getActiveTextFormatStyles(editor)).toEqual(["monospace"])
  })

  test("unwraps a multi-line fence from a caret or a selection inside it", () => {
    const editor = makeEditor("```a\nb```")
    select(editor, 5)
    applyTextFormat(editor, "monospace")
    expect(sourceOf(editor)).toBe("a\nb")

    const second = makeEditor("```a\nb\nc```")
    select(second, 4, 9)
    applyTextFormat(second, "monospace")
    expect(sourceOf(second)).toBe("a\nb\nc")
  })

  test("keeps wrapping a multi-line selection of other styles per line", () => {
    const editor = makeEditor("a\nb")
    select(editor, 0, 3)

    applyTextFormat(editor, "inlineCode")

    expect(sourceOf(editor)).toBe("`a`\n`b`")
  })

  test("unwraps every line of a multi-line selection", () => {
    const editor = makeEditor("*a*\n*b*")
    select(editor, 0, sourceOf(editor).length)

    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe("a\nb")
  })

  test("keeps the marker after a line prefix", () => {
    const editor = makeEditor("- item")
    select(editor, 0, 6)

    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe("- *item*")
  })

  test("moves a selection end that falls inside a code span out past it", () => {
    const editor = makeEditor("*bold* _italic_ ~strike~ `code`")
    select(editor, 0, sourceOf(editor).length - 1)

    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe("*bold _italic_ ~strike~ `code`*")
  })

  test("moves a selection start that falls inside a code span back before it", () => {
    const editor = makeEditor("x `code` y")
    select(editor, 4, 10)

    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe("x *`code` y*")
  })

  test("never splits a triple-backtick marker", () => {
    const editor = makeEditor("a ```b``` c")
    select(editor, 3, 8)

    applyTextFormat(editor, "italic")

    expect(sourceOf(editor)).toBe("a _```b```_ c")
  })

  test("still unwraps code when the selection is inside the span", () => {
    const editor = makeEditor("x `code` y")
    select(editor, 4, 6)

    applyTextFormat(editor, "inlineCode")

    expect(sourceOf(editor)).toBe("x code y")
  })

  test("wraps a mention as a whole and never edits inside it", () => {
    const editor = makeEditor("hi {{first_name}}!")
    select(editor, 0, sourceOf(editor).length)

    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe("*hi {{first_name}}!*")
    expect(editor.getJSON().content?.[0]?.content?.[1]?.type).toBe("mention")
  })

  test("wraps only the mention when it alone is selected", () => {
    const editor = makeEditor("hi {{first_name}}!")
    select(editor, 3, 17)

    applyTextFormat(editor, "italic")

    expect(sourceOf(editor)).toBe("hi _{{first_name}}_!")
  })

  test("wraps text that touches an emoji", () => {
    const editor = makeEditor("a")
    editor.commands.setTextSelection(2)
    editor.commands.insertContent({ type: "emoji", attrs: { name: "smile" } })
    editor.commands.insertContent("b")
    const emoji = sourceOf(editor).slice(1, -1)

    select(editor, 0, sourceOf(editor).length)
    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe(`*a${emoji}b*`)
  })

  test("treats spintax as plain text", () => {
    const editor = makeEditor("{a|b} and {c|d}")
    select(editor, 0, 5)

    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe("*{a|b}* and {c|d}")
  })

  test.each([
    ["a fence alone", "```a\nb```"],
    ["a fence between words", "x ```a\nb``` y"],
  ])("leaves a multi-line fence untouched under bold: %s", (_name, text) => {
    const editor = makeEditor(text)
    select(editor, 0, text.length)

    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe(text)
    const fence = parseFormattedText(sourceOf(editor))
      .flatMap((block) => block.spans)
      .find((span) => span.kind === "marker" && span.style === "monospace")
    expect(fence).toMatchObject({ multiline: true })
  })

  test("wraps a fence in monospace once when several of its lines are selected", () => {
    const editor = makeEditor("a\nb")
    select(editor, 0, 3)

    applyTextFormat(editor, "monospace")

    expect(sourceOf(editor)).toBe("```a\nb```")
  })

  test("typing after Bold ends the style at the closing marker", () => {
    const editor = makeEditor("say ")
    select(editor, 4)
    applyTextFormat(editor, "bold")
    editor.commands.insertContent("hello")

    expect(sourceOf(editor)).toBe("say *hello*")
    expect(applyTextFormat(editor, "bold")).toBe(true)
    editor.commands.insertContent("!")

    expect(sourceOf(editor)).toBe("say *hello*!")
  })

  test("a caret just outside a pair is not inside its style", () => {
    const editor = makeEditor("*bold*")

    select(editor, 6)
    expect(getActiveTextFormatStyles(editor)).toEqual([])
    select(editor, 0)
    expect(getActiveTextFormatStyles(editor)).toEqual([])
    select(editor, 1)
    expect(getActiveTextFormatStyles(editor)).toEqual(["bold"])
    select(editor, 5)
    expect(getActiveTextFormatStyles(editor)).toEqual(["bold"])
  })

  test.each([
    ["bold", "*bold* plain", "*bold plain*"],
    ["italic", "_it_ plain", "_it plain_"],
    ["monospace", "```a``` plain", "```a plain```"],
    ["inlineCode", "`a` plain", "`a plain`"],
  ] as const)("wrapping a selection that holds a %s pair makes one pair", (style, text, expected) => {
    const editor = makeEditor(text)
    select(editor, 0, text.length)

    applyTextFormat(editor, style)

    expect(sourceOf(editor)).toBe(expected)
  })

  test.each([
    ["bold", "*bold* plain", 3, 12, "*bold plain*"],
    ["bold", "plain *bold*", 0, 9, "*plain bold*"],
    ["italic", "_it_ plain", 2, 10, "_it plain_"],
    ["italic", "plain _it_", 0, 8, "_plain it_"],
  ] as const)("wrapping a selection that half-covers a %s pair (%j) absorbs it", (style, text, start, end, expected) => {
    const editor = makeEditor(text)
    select(editor, start, end)

    applyTextFormat(editor, style)

    expect(sourceOf(editor)).toBe(expected)
  })

  test("keeps other styles and variables when absorbing an inner pair", () => {
    const editor = makeEditor("*a* _b_ {{first_name}}")
    select(editor, 0, sourceOf(editor).length)

    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe("*a _b_ {{first_name}}*")
  })

  test("undoes a wrap in one step", () => {
    const editor = makeEditor("hello")
    select(editor, 0, 5)
    applyTextFormat(editor, "bold")

    editor.commands.undo()

    expect(sourceOf(editor)).toBe("hello")
  })
})

describe("inline commands apply to whole words", () => {
  test.each([
    ["inside", "hello", 2, "*hello*", 3],
    ["at the end of", "hi", 2, "*hi*", 3],
    ["at the start of", "hi", 0, "*hi*", 1],
    ["inside an accented", "xin chào", 6, "xin *chào*", 7],
  ])("a caret %s a word styles the word and stays inside it", (_where, text, caret, expected, after) => {
    const editor = makeEditor(text)
    select(editor, caret)

    expect(applyTextFormat(editor, "bold")).toBe(true)
    expect(sourceOf(editor)).toBe(expected)
    expect(selectedSource(editor)).toEqual([after, after])
  })

  test("typing after bold at the end of a word stays bold", () => {
    const editor = makeEditor("hi")
    select(editor, 2)

    applyTextFormat(editor, "bold")
    editor.commands.insertContent("there")

    expect(sourceOf(editor)).toBe("*hithere*")
  })

  test("a caret between spaces still gets an empty pair to type into", () => {
    const editor = makeEditor("hi ")
    select(editor, 3)

    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe("hi **")
    expect(selectedSource(editor)).toEqual([4, 4])
  })

  test("code at a caret inside a word is an empty pair: code needs no word edge", () => {
    const editor = makeEditor("hello")
    select(editor, 2)

    applyTextFormat(editor, "inlineCode")

    expect(sourceOf(editor)).toBe("he``llo")
  })

  test("a selection inside a word styles the whole word", () => {
    const editor = makeEditor("hello there")
    select(editor, 1, 3)

    expect(applyTextFormat(editor, "strikethrough")).toBe(true)
    expect(sourceOf(editor)).toBe("~hello~ there")
  })

  test("a selection half over a styled word extends the style over both", () => {
    const editor = makeEditor("*hello* world")
    select(editor, 3, 10)

    expect(applyTextFormat(editor, "bold")).toBe(true)
    expect(sourceOf(editor)).toBe("*hello world*")
  })

  test.each([
    [
      "part of a URL",
      "go https://a.io/x now",
      5,
      10,
      "go *https://a.io/x* now",
    ],
    ["part of an email", "mail a_b@c.io", 6, 8, "mail *a_b@c.io*"],
    [
      "part of an email with an apostrophe",
      "_o'hare_@example.com",
      4,
      5,
      "*_o'hare_@example.com*",
    ],
  ])("styling %s styles all of it, never inside it", (_what, text, start, end, expected) => {
    const editor = makeEditor(text)
    select(editor, start, end)

    expect(applyTextFormat(editor, "bold")).toBe(true)
    expect(sourceOf(editor)).toBe(expected)
  })

  test("a token right next to words styles the words with it", () => {
    const editor = makeEditor("see xhttps://a.io now")
    select(editor, 10)

    expect(applyTextFormat(editor, "bold")).toBe(true)
    expect(sourceOf(editor)).toBe("see *xhttps://a.io* now")
  })

  test("a second style around a styled email nests", () => {
    const editor = makeEditor("*a@b.com*")
    select(editor, 3)

    expect(applyTextFormat(editor, "italic")).toBe(true)
    expect(sourceOf(editor)).toBe("*_a@b.com_*")
  })

  test("a caret inside a URL styles the whole URL", () => {
    const editor = makeEditor("https://a.io/x")
    select(editor, 9)

    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe("*https://a.io/x*")
  })

  test("a letter outside the BMP is part of the word", () => {
    const editor = makeEditor("\u{10400}hello")
    select(editor, 2)

    expect(applyTextFormat(editor, "bold")).toBe(true)
    expect(sourceOf(editor)).toBe("*\u{10400}hello*")
  })

  test("removing a code block inside a line keeps its line breaks", () => {
    const editor = makeEditor("x```\na\n```y")
    select(editor, 5, 6)

    expect(applyTextFormat(editor, "monospace")).toBe(true)
    expect(sourceOf(editor)).toBe("x\na\ny")
  })

  test("removing a code block on lines of its own removes those lines", () => {
    const editor = makeEditor("```\na\nb\n```")
    select(editor, 4, 7)

    expect(applyTextFormat(editor, "monospace")).toBe(true)
    expect(sourceOf(editor)).toBe("a\nb")
  })
})

describe("line commands", () => {
  test("prefixes every selected line and removes the prefixes again", () => {
    const editor = makeEditor("a\nb\nc")
    select(editor, 0, 5)

    applyTextFormat(editor, "quote")
    expect(sourceOf(editor)).toBe("> a\n> b\n> c")

    applyTextFormat(editor, "quote")
    expect(sourceOf(editor)).toBe("a\nb\nc")
  })

  test("does not style the next line when the selection ends at its start", () => {
    const editor = makeEditor("a\nb")
    select(editor, 0, 2)

    applyTextFormat(editor, "quote")

    expect(sourceOf(editor)).toBe("> a\nb")
  })

  test("skips blank lines when several lines are styled and removes cleanly", () => {
    const editor = makeEditor("a\n\nb")
    select(editor, 0, 4)

    applyTextFormat(editor, "numberedList")
    expect(sourceOf(editor)).toBe("1. a\n\n2. b")

    applyTextFormat(editor, "numberedList")
    expect(sourceOf(editor)).toBe("a\n\nb")
  })

  test("reports the style active right after applying it across a blank line", () => {
    const editor = makeEditor("a\n\nb")
    select(editor, 0, 4)

    applyTextFormat(editor, "numberedList")

    expect(getActiveTextFormatStyles(editor)).toEqual(["numberedList"])
  })

  test("does not style a line the selection only touches at its start", () => {
    const editor = makeEditor("a\nbc")
    select(editor, 1, 4)

    applyTextFormat(editor, "quote")

    expect(sourceOf(editor)).toBe("a\n> bc")
  })

  test.each([
    ["quote", "> a\n\n> b"],
    ["bulletList", "- a\n\n- b"],
  ] as const)("skips blank lines for %s", (style, expected) => {
    const editor = makeEditor("a\n\nb")
    select(editor, 0, 4)

    applyTextFormat(editor, style)
    expect(sourceOf(editor)).toBe(expected)

    applyTextFormat(editor, style)
    expect(sourceOf(editor)).toBe("a\n\nb")
  })

  test.each([
    ["bulletList", "- X"],
    ["quote", "> X"],
    ["numberedList", "1. X"],
  ] as const)("typing after %s on an empty line keeps the prefix", (style, expected) => {
    const editor = makeEditor("")

    applyTextFormat(editor, style)
    editor.commands.insertContent("X")

    expect(sourceOf(editor)).toBe(expected)
  })

  test("prefixes only the line at the caret", () => {
    const editor = makeEditor("a\nb")
    select(editor, 3)

    applyTextFormat(editor, "bulletList")

    expect(sourceOf(editor)).toBe("a\n- b")
  })

  test("replaces a different line style and keeps the same ones", () => {
    const editor = makeEditor("> a\nb")
    select(editor, 0, 5)

    applyTextFormat(editor, "numberedList")

    expect(sourceOf(editor)).toBe("1. a\n2. b")
  })

  test("numbers every selected line from 1 and strips any number to remove", () => {
    const editor = makeEditor("a\nb\nc")
    select(editor, 0, 5)

    applyTextFormat(editor, "numberedList")
    expect(sourceOf(editor)).toBe("1. a\n2. b\n3. c")

    applyTextFormat(editor, "numberedList")
    expect(sourceOf(editor)).toBe("a\nb\nc")
  })

  test("goes on numbering from the numbered line right above", () => {
    const editor = makeEditor("x\n1. a\ny")
    select(editor, 7)

    expect(applyTextFormat(editor, "numberedList")).toBe(true)
    expect(sourceOf(editor)).toBe("x\n1. a\n2. y")
  })

  test("renumbers the numbered lines right below a new item", () => {
    const editor = makeEditor("1. a\nb\n1. c\n2. d\ne")
    select(editor, 5)

    applyTextFormat(editor, "numberedList")

    expect(sourceOf(editor)).toBe("1. a\n2. b\n3. c\n4. d\ne")
  })

  test("the lines after a removed item count from 1 again", () => {
    const editor = makeEditor("1. a\n2. b\n3. c\n4. d")
    select(editor, 6)

    applyTextFormat(editor, "numberedList")

    expect(sourceOf(editor)).toBe("1. a\nb\n1. c\n2. d")
  })

  test("the lines after an item turned into a bullet count from 1 again", () => {
    const editor = makeEditor("1. a\n2. b\n3. c")
    select(editor, 6)

    applyTextFormat(editor, "bulletList")

    expect(sourceOf(editor)).toBe("1. a\n- b\n1. c")
  })

  test("a bullet next to a numbered list does not renumber it", () => {
    const editor = makeEditor("1. a\nb\n2. c")
    select(editor, 5)

    applyTextFormat(editor, "bulletList")

    expect(sourceOf(editor)).toBe("1. a\n- b\n2. c")
  })

  test("renumbers the selection from 1 when some lines are numbered already", () => {
    const editor = makeEditor("5. a\nb\n9. c")
    select(editor, 0, sourceOf(editor).length)

    applyTextFormat(editor, "numberedList")

    expect(sourceOf(editor)).toBe("1. a\n2. b\n3. c")
  })

  test("numbers from 1 for a line in the middle of the text", () => {
    const editor = makeEditor("a\nb\nc")
    select(editor, 2, 5)

    applyTextFormat(editor, "numberedList")

    expect(sourceOf(editor)).toBe("a\n1. b\n2. c")
  })

  test("recognizes a typed star bullet as the bullet style", () => {
    const editor = makeEditor("* a")
    select(editor, 2)

    expect(getActiveTextFormatStyles(editor)).toEqual(["bulletList"])
    applyTextFormat(editor, "bulletList")
    expect(sourceOf(editor)).toBe("a")
  })

  test("keeps the paragraph when removing a prefix from an empty line", () => {
    const editor = makeEditor("a\n- ")
    select(editor, 4)

    applyTextFormat(editor, "bulletList")

    expect(sourceOf(editor)).toBe("a\n")
    expect(editor.state.doc.childCount).toBe(2)
  })

  test("starts a list on an empty line", () => {
    const editor = makeEditor("")

    applyTextFormat(editor, "bulletList")

    expect(sourceOf(editor)).toBe("- ")
  })
})

describe("active styles", () => {
  test("reads the styles at the caret from the parser", () => {
    const editor = makeEditor("> *a _b_ c*")
    select(editor, 6)

    expect(getActiveTextFormatStyles(editor).sort()).toEqual(
      ["bold", "italic", "quote"].sort(),
    )
  })

  test("is empty outside any pair", () => {
    const editor = makeEditor("*a* b")
    select(editor, 5)

    expect(getActiveTextFormatStyles(editor)).toEqual([])
  })
})

describe("shortcuts", () => {
  test.each([
    ["Mod-B", { key: "b" }, "*hi*"],
    ["Mod-I", { key: "i" }, "_hi_"],
    ["Mod-E", { key: "e" }, "`hi`"],
    ["Mod-Shift-X", { key: "X", keyCode: 88, shiftKey: true }, "~hi~"],
  ])("%s formats the selection", (_name, init, expected) => {
    const editor = makeEditor("hi")
    select(editor, 0, 2)

    const handled = keydown(editor, { ctrlKey: true, ...init })

    expect(handled).toBe(true)
    expect(sourceOf(editor)).toBe(expected)
  })

  test("are no-ops when the editor is not editable", () => {
    const editor = makeEditor("hi")
    select(editor, 0, 2)
    editor.setEditable(false, false)

    expect(keydown(editor, { ctrlKey: true, key: "b" })).toBe(false)
    expect(applyTextFormat(editor, "bold")).toBe(false)
    expect(sourceOf(editor)).toBe("hi")
  })
})

describe("live styling", () => {
  test("styles content and dims the markers", () => {
    const editor = makeEditor("a *b* _c_")

    const dom = editor.view.dom
    expect(dom.querySelector(".tf-bold")?.textContent).toBe("b")
    expect(dom.querySelector(".tf-italic")?.textContent).toBe("c")
    expect(
      Array.from(dom.querySelectorAll(".tf-marker")).map((m) => m.textContent),
    ).toEqual(["*", "*", "_", "_"])
  })

  test("splits around a mention and keeps its markers outside it", () => {
    const editor = makeEditor("*a {{first_name}} b*")

    const dom = editor.view.dom
    expect(
      Array.from(dom.querySelectorAll(".tf-marker")).map((m) => m.textContent),
    ).toEqual(["*", "*"])
    expect(dom.querySelector('[data-type="mention"]')).not.toBeNull()
    expect(dom.querySelectorAll(".tf-bold").length).toBeGreaterThanOrEqual(2)
  })

  test("styles a code fence that spans paragraphs", () => {
    const editor = makeEditor("```a\nb```")

    const paragraphs = editor.view.dom.querySelectorAll("p")
    expect(paragraphs[0]?.querySelector(".tf-monospace")).not.toBeNull()
    expect(paragraphs[1]?.querySelector(".tf-monospace")).not.toBeNull()
  })

  test("leaves unmatched markers and URLs unstyled", () => {
    const editor = makeEditor("2*3 https://a.b/x_y_z *open")

    expect(editor.view.dom.querySelector(".tf-marker")).toBeNull()
  })

  test("rebuilds the decorations only when the document changes", () => {
    const editor = makeEditor("*a* b")
    const before = textFormattingDecorationsKey.getState(editor.state)

    select(editor, 4)
    expect(textFormattingDecorationsKey.getState(editor.state)).toBe(before)

    editor.commands.insertContent("c")
    expect(textFormattingDecorationsKey.getState(editor.state)).not.toBe(before)
  })
})

describe("inline commands keep the other styles", () => {
  const pairCount = (source: string, style: InlineFormatStyle) =>
    parseFormattedText(source)
      .flatMap((block) => block.spans)
      .filter(
        (span) =>
          span.kind === "marker" &&
          span.side === "open" &&
          span.style === style,
      ).length

  /**
   * Where each pair of the style sits among the unmarked text (marker
   * characters not counted), so inserting markers elsewhere cannot move it.
   */
  const spansOf = (source: string, style: InlineFormatStyle) => {
    const blocks = parseFormattedText(source)
    const markers = blocks
      .flatMap((block) => block.spans)
      .filter((span) => span.kind === "marker")
    const textBefore = (position: number) =>
      position -
      markers.reduce(
        (total, span) =>
          total +
          Math.max(0, Math.min(span.range.end, position) - span.range.start),
        0,
      )
    return markerPairs(blocks)
      .filter((pair) => pair.style === style)
      .map(
        (pair) =>
          `${textBefore(pair.open.start)}-${textBefore(pair.close.end)}`,
      )
      .sort()
  }

  const lineStyleCount = (source: string, style: LineFormatStyle) =>
    parseFormattedText(source).filter((block) => block.lineStyle === style)
      .length

  test("a caret before inline code does not move the code to the text before it", () => {
    const editor = makeEditor("Hi `code`")
    select(editor, 0)

    expect(applyTextFormat(editor, "monospace")).toBe(false)
    expect(sourceOf(editor)).toBe("Hi `code`")
  })

  test("a monospace fence over a quote line does not swallow the quote", () => {
    const editor = makeEditor("first\n> quote")
    select(editor, 0, sourceOf(editor).length)

    expect(applyTextFormat(editor, "monospace")).toBe(false)
    expect(sourceOf(editor)).toBe("first\n> quote")
  })

  test("a caret before a word inside bold italicises the word and keeps the bold", () => {
    const editor = makeEditor("*hello world*")
    select(editor, 7)

    expect(applyTextFormat(editor, "italic")).toBe(true)
    expect(sourceOf(editor)).toBe("*hello _world_*")
    expect(selectedSource(editor)).toEqual([8, 8])
  })

  test("a monospace fence at the start does not move the inline code onto another word", () => {
    const editor = makeEditor("`code`code`")
    select(editor, 0)

    expect(applyTextFormat(editor, "monospace")).toBe(false)
    expect(sourceOf(editor)).toBe("`code`code`")
  })

  const markerChars = (source: string) =>
    parseFormattedText(source)
      .flatMap((block) => block.spans)
      .reduce(
        (total, span) =>
          total + (span.kind === "marker" ? span.text.length : 0),
        0,
      )

  test("wrapping across the end of an italic pair leaves the italic intact", () => {
    const editor = makeEditor("_*bold* tail_ end")
    select(editor, 3, 17)

    applyTextFormat(editor, "bold")

    expect(sourceOf(editor)).toBe("_*bold tail*_ *end*")
    expect(pairCount(sourceOf(editor), "italic")).toBe(1)
  })

  test("code over another style replaces it, as a code mark excludes the others", () => {
    const editor = makeEditor("*a* _b_ c")
    select(editor, 0, 9)

    expect(applyTextFormat(editor, "inlineCode")).toBe(true)
    expect(sourceOf(editor)).toBe("`a b c`")
  })

  const INPUTS = [
    "_*bold* tail_ end",
    "*a _b_ c* d",
    "~x *y* z~ _w_",
    "```a\nb``` *c*",
    "`code` *bold* _it_",
    "*a*\n_b_\n~c~",
    "x *a b* y _c d_ z",
    "*_both_* and ~*mix*~",
    "{{first_name}} *hi* _there_",
    "plain text only",
    "Hi `code`",
    "first\n> quote\n- item *b*",
  ]

  // A linear congruential generator: a fixed seed keeps the run reproducible.
  const random = (seed: number) => {
    let state = seed
    return () => {
      state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296
      return state / 4_294_967_296
    }
  }

  test("no inline command changes what another style formats or leaves a stray marker", () => {
    const next = random(20_260_412)
    let applied = 0
    for (let run = 0; run < 200; run++) {
      const input = INPUTS[Math.floor(next() * INPUTS.length)] as string
      const style = inlineFormatStyles[
        Math.floor(next() * inlineFormatStyles.length)
      ] as InlineFormatStyle
      const editor = makeEditor(input)
      const length = sourceOf(editor).length
      const a = Math.floor(next() * (length + 1))
      const b = next() < 0.2 ? a : Math.floor(next() * (length + 1))
      const before = sourceOf(editor)
      select(editor, Math.min(a, b), Math.max(a, b))
      // A caret legitimately gets an empty pair to type into.
      const isCaret = editor.state.selection.empty

      applied += applyTextFormat(editor, style) ? 1 : 0

      const after = sourceOf(editor)
      // The empty pair a caret gets reads as text, so only ranges are compared.
      // Code content is literal: code may only drop the pairs it encloses.
      const isCode = INLINE_FORMAT_SYNTAX[style].literalContent
      for (const other of inlineFormatStyles.filter((s) => s !== style)) {
        if (isCode) {
          expect(
            pairCount(after, other),
            `${input} ${style} ${a},${b}`,
          ).toBeLessThanOrEqual(pairCount(before, other))
          continue
        }
        if (!isCaret) {
          expect(spansOf(after, other), `${input} ${style} ${a},${b}`).toEqual(
            spansOf(before, other),
          )
        }
        expect(pairCount(after, other), `${input} ${style} ${a},${b}`).toBe(
          pairCount(before, other),
        )
      }
      for (const line of lineFormatStyles) {
        expect(lineStyleCount(after, line), `${input} ${style} ${a},${b}`).toBe(
          lineStyleCount(before, line),
        )
      }
      if (!isCaret) {
        expect(
          after.length - before.length,
          `${input} ${style} ${a},${b}`,
        ).toBe(markerChars(after) - markerChars(before))
      }
    }
    expect(applied).toBeGreaterThan(40)
  })
})
