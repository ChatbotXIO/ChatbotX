import type { LegalDocumentSlug } from "@chatbotx.io/business/tenant-legal-pages/documents"
import { LEGAL_DOCUMENT_ID } from "../components/legal-document"

const UTF8_BOM = "\uFEFF"

const FILE_STYLE =
  "body{font-family:Calibri,Arial,sans-serif;font-size:11pt;line-height:1.5;color:#000}h1{font-size:20pt}h2{font-size:14pt;margin-top:18pt}h3,h4{font-size:12pt;margin-top:12pt}p,li{white-space:pre-line}"

/**
 * A self-contained page made of the article on screen (the open dialog), so
 * React's escaping is the only escaping: a company name stays text. Null when
 * no article is shown.
 */
export const buildLegalDocumentHtml = (): string | null => {
  const article = window.document.getElementById(LEGAL_DOCUMENT_ID)
  if (!article) {
    return null
  }
  const page = window.document.implementation.createHTMLDocument(
    article.querySelector("h1")?.textContent ?? "",
  )
  page.documentElement.lang = "en"
  page.documentElement.dir = "ltr"
  const charset = page.createElement("meta")
  charset.setAttribute("charset", "utf-8")
  const style = page.createElement("style")
  style.textContent = FILE_STYLE
  page.head.prepend(charset)
  page.head.append(style)
  page.body.append(article.cloneNode(true))
  return `<!DOCTYPE html>${page.documentElement.outerHTML}`
}

/** Saves the document as an HTML file with a `.doc` name, which Word and Google Docs open. */
export const downloadLegalDocumentForWord = (slug: LegalDocumentSlug): void => {
  const html = buildLegalDocumentHtml()
  if (html === null) {
    return
  }
  const file = new Blob([UTF8_BOM, html], {
    type: "application/msword;charset=utf-8",
  })
  const url = URL.createObjectURL(file)
  const link = window.document.createElement("a")
  link.href = url
  link.download = `${slug}.doc`
  link.click()
  URL.revokeObjectURL(url)
}

/** Prints the document alone, in a hidden frame, so the settings page around the dialog never reaches the paper. */
export const printLegalDocument = (): void => {
  const html = buildLegalDocumentHtml()
  if (html === null) {
    return
  }
  const frame = window.document.createElement("iframe")
  frame.setAttribute("aria-hidden", "true")
  frame.tabIndex = -1
  frame.style.cssText =
    "position:fixed;inset-inline-end:0;bottom:0;width:0;height:0;border:0"
  frame.srcdoc = html
  frame.onload = () => {
    const frameWindow = frame.contentWindow
    if (!frameWindow) {
      frame.remove()
      return
    }
    frameWindow.onafterprint = () => frame.remove()
    frameWindow.focus()
    frameWindow.print()
  }
  window.document.body.append(frame)
}
