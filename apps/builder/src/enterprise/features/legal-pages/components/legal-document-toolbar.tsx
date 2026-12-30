"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import { toast } from "sonner"
import { LEGAL_DOCUMENT_ID } from "./legal-document"

const COPIED_LABEL_MS = 2000

/**
 * Copy the text of the document and print it; reading needs neither. The
 * preview dialog prints through its own frame and adds a download button.
 */
export const LegalDocumentToolbar = ({
  onPrint = () => window.print(),
  children,
}: {
  onPrint?: () => void
  children?: ReactNode
}) => {
  const t = useTranslations("legalPages.public")
  const [copied, setCopied] = useState(false)

  const copyText = async () => {
    const text = document.getElementById(LEGAL_DOCUMENT_ID)?.innerText ?? ""
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      toast.error(t("copyFailed"))
      return
    }
    setCopied(true)
    setTimeout(() => setCopied(false), COPIED_LABEL_MS)
  }

  return (
    <div className="legal-print-hide legal-needs-script flex flex-wrap gap-2">
      <Button onClick={copyText} size="sm" type="button" variant="outline">
        {copied ? t("copied") : t("copyText")}
      </Button>
      <Button onClick={onPrint} size="sm" type="button" variant="outline">
        {t("print")}
      </Button>
      {children}
    </div>
  )
}
