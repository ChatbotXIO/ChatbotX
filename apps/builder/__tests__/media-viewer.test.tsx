// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import {
  isViewableMedia,
  MediaViewer,
} from "../src/features/media-library/components/media-viewer"

let container: HTMLDivElement
let root: Root
const onClose = vi.fn()

const render = async (
  file: { mimeType: string; name: string; url: string } | null,
) => {
  await act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <MediaViewer file={file} onClose={onClose} />
      </NextIntlClientProvider>,
    )
  })
}

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("MediaViewer", () => {
  test("a video plays with its controls and its sound", async () => {
    await render({
      mimeType: "video/mp4",
      name: "jeans.mp4",
      url: "https://cdn.example.com/v",
    })

    const video = document.body.querySelector("video")
    expect(video?.controls).toBe(true)
    expect(video?.muted).toBe(false)
    expect(video?.getAttribute("src")).toBe("https://cdn.example.com/v")
    expect(
      document.body.querySelector("a[download='jeans.mp4']"),
    ).not.toBeNull()
  })

  test("a picture is shown whole", async () => {
    await render({
      mimeType: "image/png",
      name: "a.png",
      url: "https://cdn.example.com/a",
    })

    expect(
      document.body.querySelector("img[alt='a.png']")?.getAttribute("src"),
    ).toBe("https://cdn.example.com/a")
  })

  test("nothing is open without a file, and a document is not offered", async () => {
    await render(null)

    expect(document.body.querySelector("[role=dialog]")).toBeNull()
    expect(isViewableMedia("application/pdf")).toBe(false)
  })
})
