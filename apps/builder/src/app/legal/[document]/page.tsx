import {
  legalDocumentSlugs,
  legalDocuments,
} from "@chatbotx.io/business/tenant-legal-pages/documents"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { LegalDocument } from "@/enterprise/features/legal-pages/components/legal-document"
import { LegalDocumentToolbar } from "@/enterprise/features/legal-pages/components/legal-document-toolbar"
import "@/enterprise/features/legal-pages/legal-print.css"
import { loadLegalPage } from "./load-legal-page"

// Read from the request host on every request: a publish, unpublish, domain
// change or suspension is visible on the next load.
export const dynamic = "force-dynamic"

type Props = { params: Promise<{ document: string }> }

export default async function LegalPage({ params }: Props) {
  const { document: slug } = await params
  const page = await loadLegalPage(slug)
  if (page.kind !== "live") {
    // Answers 404 before anything is streamed; `not-found.tsx` says which kind.
    notFound()
  }
  const t = await getTranslations("legalPages.public")
  const { brand } = page

  return (
    <div className="legal-print-page min-h-svh bg-neutral-100 px-4 py-8 text-neutral-900">
      <div className="mx-auto flex max-w-3xl flex-col gap-6">
        <header className="legal-print-hide flex items-center gap-3">
          {brand.logoUrl ? (
            // biome-ignore lint/performance/noImgElement: the agency's own logo from its storage, at its natural size
            <img
              alt={brand.name ?? ""}
              className="h-10 w-auto"
              height={40}
              src={brand.logoUrl}
              width={160}
            />
          ) : null}
          {brand.name && !brand.logoUrl ? (
            <span className="font-semibold text-lg">{brand.name}</span>
          ) : null}
        </header>

        <main className="space-y-4 rounded-lg bg-white p-6 shadow-sm sm:p-10">
          <div className="legal-print-hide flex flex-wrap items-start justify-between gap-3">
            <nav aria-label={t("navLabel")} className="flex flex-wrap gap-2">
              {legalDocumentSlugs.map((tab) => (
                <a
                  aria-current={tab === slug ? "page" : undefined}
                  className="rounded-full bg-neutral-100 px-3 py-1.5 font-medium text-sm hover:bg-neutral-200 aria-[current=page]:bg-neutral-900 aria-[current=page]:text-white"
                  href={`/legal/${tab}`}
                  key={tab}
                >
                  {legalDocuments[tab].title}
                </a>
              ))}
            </nav>
            <LegalDocumentToolbar />
          </div>
          <LegalDocument document={page.document}>
            <p className="text-neutral-600 text-sm">
              {t("lastUpdated", {
                date: page.lastUpdated.toISOString().slice(0, 10),
              })}
            </p>
          </LegalDocument>
        </main>
      </div>
    </div>
  )
}
