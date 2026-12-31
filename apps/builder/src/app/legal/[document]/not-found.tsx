import { getTranslations } from "next-intl/server"
import NotFoundPage from "@/app/not-found"
import { loadRequestedLegalPage } from "./load-legal-page"

/**
 * What a missing `/legal/<page>` shows. "This agency has not published yet" is
 * told from a plain 404 by the lookup of the requested slug: only one of the
 * four documents on an agency domain with unpublished pages says so. The
 * platform host, an unknown host and any other slug get the ordinary 404 page.
 */
export default async function LegalNotFound() {
  const page = await loadRequestedLegalPage()
  if (page.kind !== "notPublished") {
    return <NotFoundPage />
  }
  const t = await getTranslations("legalPages.public")
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-2 p-6 text-center">
      <h1 className="font-semibold text-2xl tracking-tight">
        {t("notPublishedTitle")}
      </h1>
    </main>
  )
}
