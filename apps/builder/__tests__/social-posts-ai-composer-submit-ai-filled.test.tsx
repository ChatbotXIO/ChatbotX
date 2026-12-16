// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  create: vi.fn(),
  publish: vi.fn(),
  push: vi.fn(),
  studio: vi.fn(),
}))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAPIs: {
      privateCreateSocialPostAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: (input: unknown) => h.create(input),
        }),
      },
      privatePublishSocialPostAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: (input: unknown) => h.publish(input),
        }),
      },
      privateUpdateSocialPostAPI: {
        mutationOptions: (options: Record<string, unknown>) => options,
      },
      privateUpdateSocialPostAiStudioAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: (input: unknown) => h.studio(input),
        }),
      },
    },
  },
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }))
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}))
vi.mock("../src/features/social-posts/lib/invalidate-social-post", () => ({
  invalidateSocialPost: () => Promise.resolve(),
}))

const { useComposerSubmit } = await import(
  "../src/features/social-posts/hooks/use-composer-submit"
)
const { mediaSignature, readMediaJob, rememberMediaJob } = await import(
  "../src/features/social-posts-ai/lib/media-job-memory"
)

let container: HTMLDivElement
let root: Root
let save: ReturnType<typeof useComposerSubmit>["save"]

const Probe = ({
  aiFilled,
  language = null,
  media,
}: {
  aiFilled: boolean
  language?: string | null
  media?: { url: string }[]
}) => {
  save = useComposerSubmit({
    aiFilled,
    content: { media, targets: [], text: "hello" } as never,
    language,
    repeat: null,
    signatureId: null,
    socialPost: undefined,
    version: undefined,
    workspaceId: "w1",
  }).save
  return null
}
const saveNewDraft = async (
  aiFilled: boolean,
  media?: { url: string }[],
  language?: string,
  outcome: "draft" | "now" = "draft",
) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <Probe aiFilled={aiFilled} language={language} media={media} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await act(async () => {
    save(outcome)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

beforeEach(() => {
  sessionStorage.clear()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.create.mockResolvedValue({ id: "77" })
  h.studio.mockResolvedValue({ aiStudio: { aiFilled: true } })
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("useComposerSubmit and the AI-filled mark", () => {
  test("a new post saved after the idea cards wrote it is marked on the server before the push to its edit page", async () => {
    let markedAtPush = false
    h.push.mockImplementation(() => {
      markedAtPush = h.studio.mock.calls.length > 0
    })

    await saveNewDraft(true)

    expect(h.studio).toHaveBeenCalledWith({
      aiFilled: true,
      id: "77",
      workspaceId: "w1",
    })
    expect(h.push).toHaveBeenCalledWith("/space/w1/posts/77/edit")
    expect(markedAtPush).toBe(true)
  })

  test("a media job pressed with a product image's address is rewritten to the library file the save made of it", async () => {
    const address = "https://shop.example.com/p.jpg"
    rememberMediaJob("w1", "composer-x", "video", {
      context: mediaSignature([{ id: null, url: address }]),
      idempotencyKey: "k",
      jobId: "job-1",
      request: null,
      startedAt: Date.now(),
    })
    h.create.mockResolvedValue({
      id: "77",
      media: [
        {
          kind: "image",
          mediaLibraryFileId: "m1",
          mimeType: "image/jpeg",
          url: "https://cdn.example.com/m1.jpg",
        },
      ],
    })

    await saveNewDraft(false, [{ url: address }])

    expect(readMediaJob("w1", "composer-x", "video")?.context).toBe(
      mediaSignature([{ id: "m1", url: address }]),
    )
  })

  test("a hand-written new post is not marked", async () => {
    await saveNewDraft(false)

    expect(h.push).toHaveBeenCalledWith("/space/w1/posts/77/edit")
    expect(h.studio).not.toHaveBeenCalled()
  })

  test("the language picked before the post existed is kept with the new draft", async () => {
    await saveNewDraft(false, undefined, "vi")

    expect(h.studio).toHaveBeenCalledWith(
      expect.objectContaining({ id: "77", language: "vi" }),
    )
  })

  test("a refused publish reopens the new draft with its language", async () => {
    h.publish.mockRejectedValue(new Error("no messages left"))

    await saveNewDraft(false, undefined, "vi", "now")

    expect(h.studio).toHaveBeenCalledWith(
      expect.objectContaining({ id: "77", language: "vi" }),
    )
    expect(h.push).toHaveBeenCalledWith("/space/w1/posts/77/edit")
  })
})
