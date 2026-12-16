// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import messages from "../messages/en.json"
import { DraftSources } from "../src/features/social-posts-ai/components/draft-sources"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("DraftSources", () => {
  test("the draft shows its sources as links that open in a new tab", () => {
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <DraftSources sources={[{ title: "Page A", url: "https://a.vn" }]} />
        </NextIntlClientProvider>,
      )
    })
    const link = container.querySelector("a")

    expect(container.textContent).toContain("AI wrote this from 1 web page")
    expect(container.textContent).toContain("not published with the post")
    expect(link?.getAttribute("href")).toBe("https://a.vn/")
    expect(link?.getAttribute("target")).toBe("_blank")
    expect(link?.getAttribute("rel")).toContain("noopener")
  })

  test("a link that is not http(s) gets no href", () => {
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <DraftSources
            sources={[{ title: "Bad", url: "javascript:alert(1)" }]}
          />
        </NextIntlClientProvider>,
      )
    })

    expect(container.querySelector("a")?.hasAttribute("href")).toBe(false)
  })

  test("no sources render nothing", () => {
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <DraftSources sources={[]} />
        </NextIntlClientProvider>,
      )
    })

    expect(container.innerHTML).toBe("")
  })
})
