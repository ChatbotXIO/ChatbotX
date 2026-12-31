"use client"

import {
  type LegalDocument as LegalDocumentData,
  type LegalDocumentSlug,
  legalDocumentSlugs,
} from "@chatbotx.io/business/tenant-legal-pages/documents"
import type { LegalPagesDetailsInput } from "@chatbotx.io/business/tenant-legal-pages/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useEffect, useState } from "react"
import { previewLegalPagesAction } from "../actions/preview-legal-pages.action"
import { documentLabelKeys } from "../lib/document-label-keys"
import {
  downloadLegalDocumentForWord,
  printLegalDocument,
} from "../lib/legal-document-html"
import { LegalDocument } from "./legal-document"
import { LegalDocumentToolbar } from "./legal-document-toolbar"

const FAILED = "failed"
type PreviewResult = LegalDocumentData | typeof FAILED

/** The four documents filled from the values on screen (saved or not), each fetched on first view. Mount it only while open so the next opening re-reads them. */
export const LegalPagesPreviewDialog = ({
  details,
  onClose,
}: {
  details: LegalPagesDetailsInput
  onClose: () => void
}) => {
  const t = useTranslations()
  const [slug, setSlug] = useState<LegalDocumentSlug>(legalDocumentSlugs[0])
  const [results, setResults] = useState<
    Partial<Record<LegalDocumentSlug, PreviewResult>>
  >({})
  const { execute } = useAction(previewLegalPagesAction, {
    onSuccess: ({ data, input }) =>
      setResults((current) => ({ ...current, [input.document]: data })),
    onError: ({ input }) =>
      setResults((current) => ({ ...current, [input.document]: FAILED })),
  })

  const load = (document: LegalDocumentSlug) =>
    execute({ ...details, document })

  // The first tab is fetched on open; the others when chosen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, for the first tab
  useEffect(() => {
    load(legalDocumentSlugs[0])
  }, [])

  const result = results[slug]
  const retry = () => {
    setResults((current) => ({ ...current, [slug]: undefined }))
    load(slug)
  }
  const choose = (next: LegalDocumentSlug) => {
    setSlug(next)
    if (!results[next]) {
      load(next)
    }
  }

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="flex max-h-[90svh] flex-col gap-4 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {t("legalPages.settings.previewAndDownload")}
          </DialogTitle>
        </DialogHeader>
        <nav
          aria-label={t("legalPages.public.navLabel")}
          className="flex flex-wrap gap-2"
        >
          {legalDocumentSlugs.map((tab) => (
            <Button
              aria-current={tab === slug ? "page" : undefined}
              key={tab}
              onClick={() => choose(tab)}
              size="sm"
              type="button"
              variant={tab === slug ? "default" : "outline"}
            >
              {t(documentLabelKeys[tab])}
            </Button>
          ))}
        </nav>
        {result && result !== FAILED ? (
          <>
            <LegalDocumentToolbar onPrint={printLegalDocument}>
              <Button
                onClick={() => downloadLegalDocumentForWord(slug)}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("legalPages.settings.preview.downloadWord")}
              </Button>
            </LegalDocumentToolbar>
            <div className="min-h-0 overflow-y-auto rounded-md border bg-white p-4 text-neutral-900 sm:p-6">
              <LegalDocument document={result} />
            </div>
          </>
        ) : null}
        {result === undefined ? (
          <p className="flex items-center gap-2 text-muted-foreground text-sm">
            <Loader2Icon className="size-4 animate-spin" />
            {t("legalPages.settings.preview.loading")}
          </p>
        ) : null}
        {result === FAILED ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-destructive text-sm">
              {t("legalPages.settings.preview.failed")}
            </p>
            <Button onClick={retry} size="sm" type="button" variant="outline">
              {t("actions.retry")}
            </Button>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
