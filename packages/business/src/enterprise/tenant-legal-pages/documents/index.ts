import { buildCookiePolicy } from "./cookie-policy"
import { buildDpa } from "./dpa"
import type { LegalParty } from "./party"
import { buildPrivacy } from "./privacy"
import { buildTerms } from "./terms"
import type {
  LegalDocument,
  LegalDocumentBody,
  LegalDocumentSlug,
} from "./types"

export { buildLegalParty, type LegalParty } from "./party"
export { toMarkdown } from "./to-markdown"
export * from "./types"

type LegalDocumentEntry = {
  title: string
  /** Day the template text last changed (ISO date); the page shows it as "Last updated" unless a detail changed later. */
  revisedOn: string
  build: (party: LegalParty) => LegalDocument
}

const entry = (
  title: string,
  revisedOn: string,
  buildBody: (party: LegalParty) => LegalDocumentBody,
): LegalDocumentEntry => ({
  build: (party) => ({ title, ...buildBody(party) }),
  revisedOn,
  title,
})

/** Every hosted document; adding one means adding its slug in `types.ts` and an entry here. */
export const legalDocuments: Record<LegalDocumentSlug, LegalDocumentEntry> = {
  "cookie-policy": entry("Cookie Policy", "2026-12-30", buildCookiePolicy),
  dpa: entry("Data Processing Agreement", "2026-12-30", buildDpa),
  privacy: entry("Privacy Policy", "2026-12-30", buildPrivacy),
  terms: entry("Terms of Service", "2026-12-30", buildTerms),
}
