"use client"

import type { TenantLegalPagesState } from "@chatbotx.io/business/tenant-legal-pages"
import { legalDocumentSlugs } from "@chatbotx.io/business/tenant-legal-pages/documents"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { documentLabelKeys } from "../lib/document-label-keys"

/** The live pages, and the choice to use the Terms and Privacy links on the sign-up page. */
export const LegalPagesHostedBox = ({
  state,
  isPending,
  onLinkChange,
}: {
  state: TenantLegalPagesState
  isPending: boolean
  onLinkChange: (linkedOnSignUp: boolean) => void
}) => {
  const t = useTranslations()
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border bg-muted/40 p-4">
      <h4 className="font-medium text-sm">
        {t("legalPages.settings.hosted.title")}
      </h4>
      <ul className="flex flex-col gap-1.5 text-sm">
        {legalDocumentSlugs.map((slug) => {
          const url = state.urls[slug]
          return url ? (
            <li className="flex flex-wrap gap-x-2" key={slug}>
              <a
                className="font-medium text-primary hover:underline"
                href={url}
                rel="noopener noreferrer"
                target="_blank"
              >
                {t(documentLabelKeys[slug])}
              </a>
              <span className="min-w-0 break-all text-muted-foreground">
                {url}
              </span>
            </li>
          ) : null
        })}
      </ul>
      {state.linkedOnSignUp ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium text-sm">
            {t("legalPages.settings.hosted.linked")}
          </p>
          <Button
            className="h-auto min-h-8 max-w-full whitespace-normal text-start"
            disabled={isPending}
            onClick={() => onLinkChange(false)}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("legalPages.settings.hosted.undo")}
          </Button>
        </div>
      ) : (
        <Button
          className="h-auto min-h-8 max-w-full self-start whitespace-normal text-start"
          disabled={isPending}
          onClick={() => onLinkChange(true)}
          size="sm"
          type="button"
          variant="outline"
        >
          {isPending ? <Loader2Icon className="animate-spin" /> : null}
          {t("legalPages.settings.hosted.linkButton")}
        </Button>
      )}
    </section>
  )
}
