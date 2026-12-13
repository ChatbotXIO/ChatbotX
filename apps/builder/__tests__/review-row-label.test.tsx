import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { ReviewRowLabel } from "@/features/conversations/components/review-row-label"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
})

const render = (review: Parameters<typeof ReviewRowLabel>[0]["review"]) => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root?.render(<ReviewRowLabel review={review} />))
  return container
}

describe("ReviewRowLabel", () => {
  test.each([
    ["positive", "reviews.rowRecommends", "lucide-thumbs-up"],
    ["negative", "reviews.rowDoesNotRecommend", "lucide-thumbs-down"],
  ] as const)("a %s review shows a thumb and its words", (recommendation, label, icon) => {
    const view = render({ recommendation, deletedAt: null })

    expect(view.textContent).toBe(label)
    expect(view.querySelector(`svg.${icon}`)).not.toBeNull()
  })

  test("a removed review says so, whatever it recommended", () => {
    const view = render({
      recommendation: "positive",
      deletedAt: new Date("2026-12-06T00:00:00Z"),
    })

    expect(view.textContent).toBe("reviews.rowDeleted")
    expect(view.querySelector("svg")).toBeNull()
  })

  test("a review with no recommendation, and a row with no review, show nothing", () => {
    expect(render({ recommendation: null, deletedAt: null }).textContent).toBe(
      "",
    )
    act(() => root?.unmount())
    container?.remove()
    expect(render(null).textContent).toBe("")
  })
})
