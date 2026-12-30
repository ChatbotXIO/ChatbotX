import type { LegalDocument as LegalDocumentData } from "@chatbotx.io/business/tenant-legal-pages/documents"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { LegalDocument } from "../src/enterprise/features/legal-pages/components/legal-document"
import {
  buildLegalDocumentHtml,
  downloadLegalDocumentForWord,
  printLegalDocument,
} from "../src/enterprise/features/legal-pages/lib/legal-document-html"

const hostile = "<img src=x onerror=alert(1)> & \"Co\" 'Ltd'"
const legalText: LegalDocumentData = {
  title: `Terms - ${hostile}`,
  sections: [
    {
      heading: `Về ${hostile}`,
      blocks: [
        { type: "paragraph", text: `Địa chỉ:\n12 Nguyễn Huệ, ${hostile}` },
        { type: "list", items: [hostile, "Điều khoản"] },
      ],
    },
  ],
}

// jsdom's Blob has no arrayBuffer().
const readBytes = (file: Blob): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(file)
  })

const showArticle = () => {
  window.document.body.innerHTML = renderToStaticMarkup(
    <LegalDocument document={legalText} />,
  )
}

afterEach(() => {
  window.document.body.innerHTML = ""
})

describe("buildLegalDocumentHtml", () => {
  beforeEach(showArticle)

  test("a hostile company name stays text in the file, whatever the field", () => {
    const html = buildLegalDocumentHtml() ?? ""
    const file = new DOMParser().parseFromString(html, "text/html")

    expect(file.querySelector("img, script")).toBeNull()
    expect(file.querySelector("h1")?.textContent).toBe(legalText.title)
    expect(file.querySelector("h2")?.textContent).toBe(
      legalText.sections[0]?.heading,
    )
    expect(file.querySelectorAll("li")[0]?.textContent).toBe(hostile)
  })

  test("is a UTF-8 document with the Vietnamese text and address lines intact", () => {
    const html = buildLegalDocumentHtml() ?? ""

    expect(html.startsWith("<!DOCTYPE html>")).toBe(true)
    expect(html).toContain('<meta charset="utf-8">')
    expect(html).toContain("12 Nguyễn Huệ")
    expect(html).toContain("white-space:pre-line")
  })

  test("is null when no article is shown", () => {
    window.document.body.innerHTML = ""
    expect(buildLegalDocumentHtml()).toBeNull()
  })
})

describe("downloadLegalDocumentForWord", () => {
  const created: Blob[] = []
  const click = vi.fn()
  let download = ""

  beforeEach(() => {
    showArticle()
    created.length = 0
    URL.createObjectURL = vi.fn((blob: Blob) => {
      created.push(blob)
      return "blob:legal"
    })
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      download = this.download
      click(this.href)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    click.mockClear()
  })

  test("saves a UTF-8 .doc named after the page, then releases the blob URL", async () => {
    downloadLegalDocumentForWord("cookie-policy")

    expect(download).toBe("cookie-policy.doc")
    expect(click).toHaveBeenCalledWith("blob:legal")
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:legal")
    const [file] = created
    expect(file?.type).toBe("application/msword;charset=utf-8")
    const bytes = await readBytes(file)
    // A byte-order mark, so Word reads Vietnamese correctly.
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    expect(new TextDecoder().decode(bytes)).toContain("Nguyễn Huệ")
  })
})

describe("printLegalDocument", () => {
  beforeEach(showArticle)

  afterEach(() => {
    for (const frame of Array.from(
      window.document.querySelectorAll("iframe"),
    )) {
      frame.remove()
    }
  })

  test("prints the document alone from a hidden frame, then removes it", () => {
    printLegalDocument()
    const frame = window.document.querySelector("iframe")
    if (!frame) {
      throw new Error("no print frame")
    }
    const print = vi.fn()
    const frameWindow = { focus: vi.fn(), print } as unknown as Window
    Object.defineProperty(frame, "contentWindow", { value: frameWindow })

    expect(frame.getAttribute("aria-hidden")).toBe("true")
    expect(frame.srcdoc).toBe(buildLegalDocumentHtml())
    frame.onload?.(new Event("load"))
    expect(print).toHaveBeenCalledOnce()
    ;(frameWindow as Window).onafterprint?.(new Event("afterprint"))
    expect(window.document.querySelector("iframe")).toBeNull()
  })
})
