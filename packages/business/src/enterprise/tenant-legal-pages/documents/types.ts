export const legalDocumentSlugs = [
  "terms",
  "privacy",
  "cookie-policy",
  "dpa",
] as const

export type LegalDocumentSlug = (typeof legalDocumentSlugs)[number]

type ParagraphBlock = { type: "paragraph"; text: string }
type ListBlock = { type: "list"; items: string[] }
export type LegalBlock = ParagraphBlock | ListBlock

/** A heading with its text; `subsections` nest one heading level deeper, as in the source texts. */
export type LegalSection = {
  heading: string
  blocks: LegalBlock[]
  subsections?: LegalSection[]
}

/**
 * Plain text only: the renderers escape it, so company input cannot inject markup.
 * `intro` is the text between the title and the first heading.
 */
export type LegalDocument = {
  title: string
  intro?: LegalBlock[]
  sections: LegalSection[]
}

/** What a builder writes; the registry adds the title. */
export type LegalDocumentBody = Omit<LegalDocument, "title">

export const paragraph = (text: string): ParagraphBlock => ({
  type: "paragraph",
  text,
})

export const bulletList = (items: string[]): ListBlock => ({
  type: "list",
  items,
})

export const section = (
  heading: string,
  blocks: LegalBlock[],
  subsections?: LegalSection[],
): LegalSection =>
  subsections ? { blocks, heading, subsections } : { blocks, heading }
