// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({ error: vi.fn(), studio: vi.fn() }))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("sonner", () => ({ toast: { error: h.error } }))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAPIs: {
      privateUpdateSocialPostAiStudioAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: (input: unknown) => h.studio(input),
        }),
      },
    },
  },
}))
vi.mock("../src/features/social-posts/lib/invalidate-social-post", () => ({
  invalidateSocialPost: () => Promise.resolve(),
}))

const { useAiFilled } = await import(
  "../src/features/social-posts-ai/hooks/use-ai-filled"
)

type Post = Parameters<typeof useAiFilled>[0]

let container: HTMLDivElement
let root: Root
let current: ReturnType<typeof useAiFilled>

const Probe = ({ post }: { post: Post }) => {
  current = useAiFilled(post, "w1")
  return null
}
const mount = async (post: Post) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <Probe post={post} />
      </QueryClientProvider>,
    )
  })
}

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.studio.mockResolvedValue({ aiStudio: null })
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("useAiFilled", () => {
  test("reads the mark the server keeps with the post", async () => {
    await mount({ aiStudio: { aiFilled: true }, id: "77" })

    expect(current.aiFilled).toBe(true)
  })

  test("a new post starts unmarked and writes nothing until it is saved", async () => {
    await mount(undefined)
    expect(current.aiFilled).toBe(false)

    await act(() => current.set(true))

    expect(current.aiFilled).toBe(true)
    expect(h.studio).not.toHaveBeenCalled()
  })

  test("clearing the text drops the mark of a saved post on the server, once", async () => {
    await mount({ aiStudio: { aiFilled: true }, id: "77" })

    await act(() => current.set(false))
    await act(() => current.set(false))

    expect(current.aiFilled).toBe(false)
    expect(h.studio).toHaveBeenCalledTimes(1)
    expect(h.studio).toHaveBeenCalledWith({
      aiFilled: null,
      id: "77",
      workspaceId: "w1",
    })
  })

  test("filling a saved post's empty editor marks it on the server", async () => {
    await mount({ aiStudio: null, id: "77" })

    await act(() => current.set(true))

    expect(h.studio).toHaveBeenCalledWith({
      aiFilled: true,
      id: "77",
      workspaceId: "w1",
    })
  })

  test("a refused write puts the mark back and says so", async () => {
    h.studio.mockRejectedValue(new Error("boom"))
    await mount({ aiStudio: { aiFilled: true }, id: "77" })

    await act(() => current.set(false))
    await act(() => Promise.resolve())

    expect(current.aiFilled).toBe(true)
    expect(h.error).toHaveBeenCalled()
  })
})
