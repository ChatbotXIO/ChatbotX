// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { ComposerAiMediaRow } from "../src/features/social-posts-ai/components/composer-ai-media-row"
import type { ComposerMediaActions } from "../src/features/social-posts-ai/components/composer-media-maker"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const IMAGE = "Create an image for this post"
const VIDEO = "Create a video from this post"

const actions = (
  changes: Partial<ComposerMediaActions> = {},
): ComposerMediaActions => ({
  canDrawImages: true,
  canMakeVideo: true,
  drawImage: vi.fn(),
  isBusy: false,
  makeVideo: vi.fn(),
  ...changes,
})
const render = (media: ComposerMediaActions | undefined, disabled = false) =>
  act(() =>
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ComposerAiMediaRow disabled={disabled} media={media} />
      </NextIntlClientProvider>,
    ),
  )
const button = (label: string) =>
  Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent === label,
  )

describe("ComposerAiMediaRow", () => {
  test("offers both buttons, and each press starts its own job", () => {
    const media = actions()
    render(media)

    act(() => button(IMAGE)?.click())
    act(() => button(VIDEO)?.click())

    expect(media.drawImage).toHaveBeenCalledTimes(1)
    expect(media.makeVideo).toHaveBeenCalledTimes(1)
  })

  test("shows only what the connected AI can make, and nothing before the status is known", () => {
    render(actions({ canMakeVideo: false }))
    expect(button(IMAGE)).toBeDefined()
    expect(button(VIDEO)).toBeUndefined()

    render(actions({ canDrawImages: false, canMakeVideo: false }))
    expect(container.querySelectorAll("button")).toHaveLength(0)

    render(undefined)
    expect(container.querySelectorAll("button")).toHaveLength(0)
  })

  test("both buttons wait while a job runs or the post is locked", () => {
    render(actions({ isBusy: true }))
    expect(button(IMAGE)?.disabled).toBe(true)
    expect(button(VIDEO)?.disabled).toBe(true)

    render(actions(), true)
    expect(button(IMAGE)?.disabled).toBe(true)
    expect(button(VIDEO)?.disabled).toBe(true)
  })
})
