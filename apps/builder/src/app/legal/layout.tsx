import type { Metadata } from "next"
import { getTranslations } from "next-intl/server"
import type { ReactNode } from "react"
import { loadRequestedLegalPage } from "./[document]/load-legal-page"

/**
 * The head of every /legal response. Next renders a 404 twice (the page's own
 * metadata, then the not-found boundary's), so only a layout's metadata
 * reaches both. On an agency domain the root layout's platform title, icon and
 * manifest must be overridden: the agency's own, or none (`null` removes one).
 */
export async function generateMetadata(): Promise<Metadata> {
  const page = await loadRequestedLegalPage()
  if (page.kind === "notFound") {
    return {}
  }
  const head = {
    icons: page.brand.faviconUrl
      ? [{ rel: "icon", url: page.brand.faviconUrl }]
      : null,
    manifest: null,
  }
  // The description is set too, or the root layout's would show.
  if (page.kind === "live") {
    const title = [page.document.title, page.brand.name]
      .filter(Boolean)
      .join(" · ")
    return { ...head, description: title, title }
  }
  const t = await getTranslations()
  if (page.kind === "notPublished") {
    const title = t("legalPages.public.notPublishedTitle")
    return { ...head, description: title, title }
  }
  return {
    ...head,
    description: t("notFound.description"),
    title: t("notFound.title"),
  }
}

export default function LegalLayout({ children }: { children: ReactNode }) {
  return children
}
