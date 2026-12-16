// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

vi.mock(
  "../src/features/social-posts-ai/components/media-job-progress",
  () => ({
    MediaJobProgress: () => null,
  }),
)
vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}))

const { AiImageRow } = await import(
  "../src/features/social-posts-ai/components/ai-image-row"
)
const { useMediaErrorMessage } = await import(
  "../src/features/social-posts-ai/hooks/use-media-error-message"
)

const creation = {
  cancel: vi.fn(),
  errorCode: "",
  isCanceling: false,
  phase: "idle" as const,
  progress: null,
}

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

const render = (node: React.ReactNode) =>
  act(() =>
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        {node}
      </NextIntlClientProvider>,
    ),
  )
const button = (label: string) =>
  Array.from(container.querySelectorAll("button")).find((el) =>
    el.textContent?.includes(label),
  ) as HTMLButtonElement
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })

describe("AiImageRow", () => {
  const draw = (onDraw = vi.fn()) => {
    render(
      <AiImageRow
        canDraw
        creation={creation}
        disabled={false}
        onDraw={onDraw}
        workspaceId="ws-1"
      />,
    )
    return onDraw
  }

  test("a press with nothing chosen sends no options", () => {
    const onDraw = draw()

    act(() => button("Create an image for this post").click())

    expect(onDraw).toHaveBeenCalledWith({})
  })

  test("sends the chosen style and the seller's hints as direction; a chip pressed again clears the style", () => {
    const onDraw = draw()
    const input = container.querySelector("input") as HTMLInputElement

    act(() => button("Flat lay").click())
    type(input, "  wooden background ")
    act(() => button("Create an image for this post").click())
    act(() => button("Flat lay").click())
    act(() => button("Create an image for this post").click())

    expect(onDraw).toHaveBeenNthCalledWith(1, {
      direction: "wooden background",
      style: "flatLay",
    })
    expect(onDraw).toHaveBeenNthCalledWith(2, {
      direction: "wooden background",
    })
    expect(input.maxLength).toBe(300)
  })

  test("the whole description sits behind Advanced, wins over the hints, and disables them", () => {
    const onDraw = draw()
    expect(container.querySelectorAll("input")).toHaveLength(1)

    act(() => button("Advanced").click())
    const [hints, whole] = Array.from(container.querySelectorAll("input"))
    type(hints, "bright light")
    type(whole, "a red cup on a table")
    act(() => button("Create an image for this post").click())

    expect(hints.disabled).toBe(true)
    expect(onDraw).toHaveBeenCalledWith({ prompt: "a red cup on a table" })
  })
})

describe("useMediaErrorMessage", () => {
  test("a refused picture tells the seller to change the prompt or the picture", () => {
    let message = ""
    const Probe = () => {
      message = useMediaErrorMessage("image")("contentRejected")
      return null
    }

    render(<Probe />)

    expect(message).toBe(messages.socialPostsAi.media.errors.contentRejected)
    expect(message).toContain("prompt or the picture")
  })
})
