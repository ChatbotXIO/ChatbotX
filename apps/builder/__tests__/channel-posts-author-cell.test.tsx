// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  PostAuthorCell,
  PostPageLabel,
} from "@/features/channel-posts/components/post-author-label"
import { POST_GRID } from "@/features/channel-posts/components/post-row"
import { COMPOSED_POST_GRID } from "@/features/social-posts/components/composed-posts-table"

const LAST_COLUMN_REM = /_(\d+(?:\.\d+)?)rem\]/

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

let root: Root | undefined
let container: HTMLDivElement | undefined

const mount = (node: React.ReactNode) => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root?.render(node)
  })
  return container
}

const render = (post: Parameters<typeof PostAuthorCell>[0]["post"]) =>
  mount(<PostAuthorCell pageAvatar={null} post={post} />)

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
})

describe("PostAuthorCell", () => {
  const names = (view: HTMLElement) =>
    Array.from(view.querySelectorAll(".truncate")).map(
      (node) => node.textContent,
    )

  test("a creator shows their initials while no picture is known, then the name", () => {
    const view = render({
      authorAvatar: null,
      authorExternalId: "x1",
      authorName: "An Nguyen",
      channel: "messenger",
      inboxName: "Shop Page",
    })

    expect(names(view)).toEqual(["An Nguyen"])
    expect(view.textContent).toContain("AN")
    expect(view.textContent).not.toContain("posts.detail.owner")
  })

  test("a post with no creator shows the owner page with its initials, name and tag", () => {
    const view = render({
      authorAvatar: null,
      authorExternalId: null,
      authorName: null,
      channel: "messenger",
      inboxName: "Shop Page",
    })

    expect(view.textContent).toContain("SP")
    const column = view.querySelector(".flex-col")
    const [name, tag] = Array.from(column?.children ?? [])
    expect(name?.textContent).toBe("Shop Page")
    expect(tag?.textContent).toBe("posts.detail.ownerPage")
  })
})

describe("PostPageLabel", () => {
  test("shows the page name with its initials while no picture is known", () => {
    const view = mount(<PostPageLabel avatar={null} name="Bán Hàng Tự Động" />)

    expect(view.querySelector(".truncate")?.textContent).toBe(
      "Bán Hàng Tự Động",
    )
    expect(view.textContent).toContain("BH")
  })
})

describe("table grids", () => {
  test("the channel table keeps its fixed columns at 27.5rem and lets the author column share the rest", () => {
    expect(POST_GRID).toContain(
      "[minmax(0,2fr)_11rem_minmax(10rem,1fr)_6.5rem]",
    )
  })

  test("the composed table has its own grid, and its actions column fits four 28 px buttons", () => {
    expect(COMPOSED_POST_GRID).not.toBe(POST_GRID)
    const actions = COMPOSED_POST_GRID.match(LAST_COLUMN_REM)
    const rem = Number(actions?.[1])
    // 4 buttons of 1.75rem + 3 gaps of 0.25rem + 1rem of padding.
    expect(rem).toBeGreaterThanOrEqual(4 * 1.75 + 3 * 0.25 + 1)
  })
})
