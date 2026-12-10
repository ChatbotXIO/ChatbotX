// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { PostThumbnail } from "../src/features/post-analytics/components/post-thumbnail"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
})

describe("PostThumbnail", () => {
  test("an image that fails to load (expired or deleted address) becomes the placeholder icon, not a broken image", async () => {
    await act(() =>
      root.render(<PostThumbnail src="https://cdn.example.com/gone.png" />),
    )
    const image = container.querySelector("img")
    expect(image).not.toBeNull()

    await act(() => {
      image?.dispatchEvent(new Event("error"))
    })
    expect(container.querySelector("img")).toBeNull()
    expect(container.querySelector("svg")).not.toBeNull()
  })

  test("a new address after a failure is tried again", async () => {
    await act(() =>
      root.render(<PostThumbnail src="https://cdn.example.com/gone.png" />),
    )
    await act(() => {
      container.querySelector("img")?.dispatchEvent(new Event("error"))
    })
    await act(() =>
      root.render(<PostThumbnail src="https://cdn.example.com/new.png" />),
    )
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "https://cdn.example.com/new.png",
    )
  })

  test("the frame takes the caller's size", async () => {
    await act(() =>
      root.render(<PostThumbnail className="size-16 rounded-lg" src={null} />),
    )
    const frame = container.firstElementChild
    expect(frame?.className).toContain("size-16")
    expect(frame?.className).not.toContain("size-10")
  })
})
