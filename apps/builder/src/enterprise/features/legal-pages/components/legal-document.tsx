import type {
  LegalBlock,
  LegalDocument as LegalDocumentData,
  LegalSection,
} from "@chatbotx.io/business/tenant-legal-pages/documents"
import type { ReactNode } from "react"

/** Id of the article, read by the toolbar to copy the text. */
export const LEGAL_DOCUMENT_ID = "legal-document"

const Block = ({ block }: { block: LegalBlock }) =>
  block.type === "paragraph" ? (
    <p className="whitespace-pre-line">{block.text}</p>
  ) : (
    <ul className="list-disc space-y-1 ps-6">
      {block.items.map((item) => (
        <li className="whitespace-pre-line" key={item}>
          {item}
        </li>
      ))}
    </ul>
  )

const HEADING_BY_LEVEL = {
  2: "pt-2 font-semibold text-xl",
  3: "pt-1 font-semibold text-lg",
  4: "font-semibold text-base",
} as const

const Section = ({
  section,
  level,
}: {
  section: LegalSection
  level: keyof typeof HEADING_BY_LEVEL
}) => {
  const Heading = `h${level}` as const
  const nestedLevel = Math.min(level + 1, 4) as keyof typeof HEADING_BY_LEVEL
  return (
    <section className="space-y-3">
      <Heading className={HEADING_BY_LEVEL[level]}>{section.heading}</Heading>
      {section.blocks.map((block) => (
        <Block
          block={block}
          key={block.type === "paragraph" ? block.text : block.items.join()}
        />
      ))}
      {(section.subsections ?? []).map((nested) => (
        <Section key={nested.heading} level={nestedLevel} section={nested} />
      ))}
    </section>
  )
}

/**
 * One legal document as text. Shared by the public page and the preview dialog;
 * it is plain markup (no hooks, no server APIs) and React escapes every value,
 * so company input cannot inject HTML. The documents are English, whatever the
 * interface language.
 */
export const LegalDocument = ({
  document,
  children,
}: {
  document: LegalDocumentData
  /** Shown under the title, e.g. the "Last updated" line. */
  children?: ReactNode
}) => (
  <article
    className="legal-document space-y-4 text-[15px] leading-7"
    dir="ltr"
    id={LEGAL_DOCUMENT_ID}
    lang="en"
  >
    <h1 className="font-semibold text-3xl tracking-tight">{document.title}</h1>
    {children}
    {(document.intro ?? []).map((block) => (
      <Block
        block={block}
        key={block.type === "paragraph" ? block.text : block.items.join()}
      />
    ))}
    {document.sections.map((section) => (
      <Section key={section.heading} level={2} section={section} />
    ))}
  </article>
)
