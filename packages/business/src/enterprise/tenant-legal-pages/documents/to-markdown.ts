import type { LegalBlock, LegalDocument, LegalSection } from "./types"

// CommonMark lets any ASCII punctuation be backslash-escaped. Text here is
// plain: structure comes only from the blocks, so every character that can
// start inline markup, a link, an image, HTML or an entity is escaped, in
// template text and company values alike.
const INLINE_SPECIAL = /[\\`*_[\]<>&|~]/g
// Characters that open a block (heading, list, quote, setext underline) when
// they begin a line, and an ordered-list marker such as `1.` or `1)`.
const LINE_START_BLOCK = /^(?:([#+\-=])|(\d{1,9})([.)]))/
const LINE_BREAK = /\r\n|\r|\n/
const HARD_BREAK = "\\\n"

const escapeLine = (line: string): string => {
  const escaped = line.replace(INLINE_SPECIAL, "\\$&")
  return escaped.replace(
    LINE_START_BLOCK,
    (_match, marker: string | undefined, digits?: string, closing?: string) =>
      marker ? `\\${marker}` : `${digits}\\${closing}`,
  )
}

const textLines = (text: string): string[] =>
  text
    .split(LINE_BREAK)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(escapeLine)

/** Lines stay in one paragraph, joined by hard breaks; blank lines cannot start a new block. */
const escapeText = (text: string, indent = ""): string =>
  textLines(text).join(`${HARD_BREAK}${indent}`)

const escapeHeading = (text: string): string => textLines(text).join(" ")

const blockToMarkdown = (block: LegalBlock): string =>
  block.type === "paragraph"
    ? escapeText(block.text)
    : block.items.map((item) => `- ${escapeText(item, "  ")}`).join("\n")

/** The title is `#`, a top-level section `##`, and each nested level one `#` deeper. */
const sectionToMarkdown = (entry: LegalSection, level: number): string[] => [
  `${"#".repeat(level)} ${escapeHeading(entry.heading)}`,
  ...entry.blocks.map(blockToMarkdown),
  ...(entry.subsections ?? []).flatMap((nested) =>
    sectionToMarkdown(nested, level + 1),
  ),
]

/** Serialises a document; the output is safe to paste into any Markdown renderer. */
export const toMarkdown = (document: LegalDocument): string => {
  const parts = [
    `# ${escapeHeading(document.title)}`,
    ...(document.intro ?? []).map(blockToMarkdown),
    ...document.sections.flatMap((entry) => sectionToMarkdown(entry, 2)),
  ]
  return `${parts.join("\n\n")}\n`
}
