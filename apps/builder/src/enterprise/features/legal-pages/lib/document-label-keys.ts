import type { LegalDocumentSlug } from "@chatbotx.io/business/tenant-legal-pages/documents"

/** Interface-language name of each page; the documents themselves are English. */
export const documentLabelKeys = {
  terms: "legalPages.settings.documents.terms",
  privacy: "legalPages.settings.documents.privacy",
  "cookie-policy": "legalPages.settings.documents.cookiePolicy",
  dpa: "legalPages.settings.documents.dpa",
} as const satisfies Record<LegalDocumentSlug, string>
