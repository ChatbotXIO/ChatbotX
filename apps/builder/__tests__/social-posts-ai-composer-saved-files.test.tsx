// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import {
  buildContent,
  type ComposerMedia,
  type ComposerPost,
  type ComposerState,
  EMPTY_COMPOSER_STATE,
} from "../src/features/social-posts/lib/composer-state"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  create: vi.fn(),
  getMedia: vi.fn(),
  handlers: {} as Record<string, (event: unknown) => void>,
  listeners: [] as Record<string, (event: unknown) => void>[],
  update: vi.fn(),
}))

const query = (name: string, run: (input: unknown) => unknown) => ({
  key: () => [name],
  queryOptions: ({ input, ...rest }: { input: unknown }) => ({
    ...rest,
    queryFn: () => run(input),
    queryKey: [name, input],
  }),
})
const mutation = (run: (input: unknown) => unknown) => ({
  mutationOptions: (options: Record<string, unknown>) => ({
    ...options,
    mutationFn: (input: unknown) => run(input),
  }),
})

vi.mock("../src/features/social-posts-ai/components/ai-in-use-line", () => ({
  AiInUseLine: () => null,
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAPIs: {
      privateCreateSocialPostAPI: mutation((input) => h.create(input)),
      privatePublishSocialPostAPI: mutation(() => null),
      privateUpdateSocialPostAPI: mutation((input) => h.update(input)),
      privateUpdateSocialPostAiStudioAPI: mutation(() => ({ aiStudio: null })),
    },
    socialPostsAiAPIs: {
      privateCancelMediaAPI: mutation(() => ({})),
      privateCreateMediaAPI: mutation(() => ({ id: "job-1" })),
      privateGetMediaAPI: query("media", (input) => h.getMedia(input)),
      privateWriteVideoPromptAPI: mutation(() => ({ prompt: "" })),
      privateGetStatusAPI: query("status", () => ({
        ai: { canDrawImages: true, canMakeVideo: true, canSpeak: false },
        limits: { maxScenes: 6 },
      })),
    },
  },
}))
vi.mock("@/features/realtime/use-workspace-realtime-events", () => ({
  useWorkspaceRealtimeEvents: (
    handlers: Record<string, (event: unknown) => void>,
  ) => {
    // Every job hook of the screen listens (a slideshow and a filmed video):
    // an event reaches each, as the realtime channel does.
    const all = [...h.listeners, handlers]
    h.listeners = all
    h.handlers = {
      aiMediaJobChanged: (event: unknown) => {
        for (const listener of all) {
          listener.aiMediaJobChanged?.(event)
        }
      },
    }
  },
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: ({ children }: { children: React.ReactNode }) =>
    children,
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
  }),
}))
vi.mock("../src/features/social-posts/lib/invalidate-social-post", () => ({
  invalidateSocialPost: () => Promise.resolve(),
}))

const { useComposerSubmit } = await import(
  "../src/features/social-posts/hooks/use-composer-submit"
)
const { useComposerMediaMaker } = await import(
  "../src/features/social-posts-ai/components/composer-media-maker"
)
const { mediaSignature } = await import(
  "../src/features/social-posts-ai/lib/media-job-memory"
)
const { placeVideo } = await import(
  "../src/features/social-posts-ai/lib/place-video"
)
const { applySavedFiles, savedFilesOf } = await import(
  "../src/features/social-posts-ai/lib/saved-files"
)

const W = "w1"
const ADDRESS = "https://shop.example.com/p.jpg"
const PRODUCT: ComposerMedia = {
  id: null,
  kind: "image",
  mimeType: "image/*",
  name: "p.jpg",
  url: ADDRESS,
}
const LIBRARY = {
  id: "m1",
  kind: "image" as const,
  mimeType: "image/jpeg",
  name: "m1.jpg",
  url: "https://cdn.example.com/m1.jpg",
}
const VIDEO = {
  aiGenerated: true,
  id: "v1",
  mimeType: "video/mp4",
  name: "v.mp4",
  url: "https://cdn.example.com/v.mp4",
}
const target = (destinationId: string) => ({
  contentType: null,
  customised: false,
  destinationId,
  firstComment: "",
  media: null,
  options: {},
  parts: [],
  scheduledAt: null,
  text: "",
})
const resourceOf = (file: typeof LIBRARY) => ({
  kind: file.kind,
  mediaLibraryFileId: file.id,
  mimeType: file.mimeType,
  url: file.url,
})
/** What the server answers to the save of the draft: the address is a library file now. */
const savedPost = () =>
  ({
    id: "post-5",
    media: [resourceOf(LIBRARY)],
    targets: [
      {
        destination: { id: "fb" },
        media: [resourceOf(LIBRARY)],
        overridesMedia: false,
      },
      {
        destination: { id: "tt" },
        media: [resourceOf(LIBRARY)],
        overridesMedia: false,
      },
    ],
  }) as unknown as ComposerPost

let container: HTMLDivElement
let root: Root
let state: ComposerState
let save: () => void
let openVideo: () => void

const isVideoOnlyTarget = (id: string) => id === "tt"

/** The composer of an existing draft, wired the way `ComposerForm` wires it. */
const Composer = () => {
  const [current, setState] = useState<ComposerState>({
    ...EMPTY_COMPOSER_STATE,
    media: [PRODUCT],
    targets: [target("fb"), target("tt")],
    text: "Cà phê muối. Lạnh và béo. Ghé quán nhé.",
  })
  state = current
  const submit = useComposerSubmit({
    aiFilled: false,
    language: null,
    content: buildContent(current),
    onFilesSaved: (saved) => setState((now) => applySavedFiles(now, saved)),
    repeat: null,
    signatureId: null,
    socialPost: { id: "post-5", status: "draft", targets: [] } as never,
    version: undefined,
    workspaceId: W,
  })
  const maker = useComposerMediaMaker({
    language: null,
    attachVideo: (files) =>
      setState((now) => placeVideo(now, files, isVideoOnlyTarget)),
    images: current.media,
    postId: "post-5",
    postText: current.text,
    scope: "post-5",
    signature: mediaSignature([
      ...current.media,
      ...current.targets.flatMap((item) =>
        isVideoOnlyTarget(item.destinationId) ? (item.media ?? []) : [],
      ),
    ]),
    unsaved: false,
    workspaceId: W,
  })
  save = () => submit.save("draft")
  openVideo = () =>
    maker
      .actionsFor({ creation: {} as never, draw: vi.fn(), isBusy: false })
      ?.makeVideo()
  return (
    <div>
      {maker.panelFor({ creation: {} as never, draw: vi.fn(), isBusy: false })}
    </div>
  )
}

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const button = (text: string) =>
  Array.from(document.body.querySelectorAll("button")).find(
    (element) => element.textContent?.trim() === text,
  )
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
  await flush()
}

beforeEach(async () => {
  sessionStorage.clear()
  h.update.mockResolvedValue(savedPost())
  h.getMedia.mockResolvedValue({
    errorCode: null,
    id: "job-1",
    kind: "video",
    progress: { done: 1, total: 3 },
    resultFileIds: [],
    resultFiles: [],
    status: "running",
  })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <Composer />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("a composer that stays open after saving a draft", () => {
  test("a video pressed with a product image lands on the TikTok page after the save, and the next save does not import the address again", async () => {
    await act(() => openVideo())
    await press(button("Render video"))
    expect(h.getMedia).toHaveBeenCalled()

    await act(async () => {
      save()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await flush()
    // The save made a library file of the address, in the composer and in the jobs.
    expect(buildContent(state).media).toEqual([{ mediaLibraryFileId: "m1" }])

    h.getMedia.mockResolvedValue({
      errorCode: null,
      id: "job-1",
      kind: "video",
      progress: { done: 3, total: 3 },
      resultFileIds: ["v1"],
      resultFiles: [VIDEO],
      status: "ready",
    })
    await act(() =>
      h.handlers.aiMediaJobChanged?.({ data: { jobId: "job-1" } }),
    )
    await flush()

    const tiktok = state.targets.find((item) => item.destinationId === "tt")
    expect(tiktok?.media).toEqual([
      expect.objectContaining({ aiGenerated: true, id: "v1", kind: "video" }),
    ])
    expect(
      state.targets.find((item) => item.destinationId === "fb")?.media,
    ).toBeNull()
    expect(state.media.map((file) => file.id)).toEqual(["m1"])
    const next = buildContent(state)
    expect(JSON.stringify(next)).not.toContain(ADDRESS)
    expect(
      next.targets?.find((item) => item.destinationId === "tt")?.media,
    ).toEqual([{ mediaLibraryFileId: "v1" }])
  })
})

describe("what a save made of the files it sent by address", () => {
  test("shared and destination-owned files are paired in the order sent; a list stored with another length is not paired", () => {
    const sent = {
      media: [{ url: ADDRESS }, { mediaLibraryFileId: "own" }],
      targets: [
        {
          destinationId: "tt",
          media: [{ url: "https://shop.example.com/own.jpg" }],
        },
      ],
    }
    const stored = {
      media: [resourceOf(LIBRARY), resourceOf({ ...LIBRARY, id: "own" })],
      targets: [
        {
          destination: { id: "tt" },
          media: [resourceOf({ ...LIBRARY, id: "m2" })],
          overridesMedia: true,
        },
      ],
    } as unknown as ComposerPost

    const saved = savedFilesOf(sent as never, stored)

    expect(saved.get(ADDRESS)?.id).toBe("m1")
    expect(saved.get("https://shop.example.com/own.jpg")?.id).toBe("m2")
    expect(
      savedFilesOf(
        { media: [{ url: ADDRESS }] } as never,
        { media: [], targets: [] } as unknown as ComposerPost,
      ).size,
    ).toBe(0)
  })

  test("the composer's shared and own files are swapped for the library files, and only those", () => {
    const own: ComposerMedia = {
      ...PRODUCT,
      name: "o",
      url: "https://shop.example.com/own.jpg",
    }
    const saved = new Map<string, ComposerMedia>([
      [ADDRESS, LIBRARY],
      [own.url, { ...LIBRARY, id: "m2" }],
    ])

    const next = applySavedFiles(
      {
        ...EMPTY_COMPOSER_STATE,
        media: [PRODUCT, { ...LIBRARY, id: "kept" }],
        targets: [{ ...target("tt"), media: [own] }, target("fb")],
      },
      saved,
    )

    expect(next.media.map((file) => file.id)).toEqual(["m1", "kept"])
    expect(next.targets[0]?.media?.map((file) => file.id)).toEqual(["m2"])
    expect(next.targets[1]?.media).toBeNull()
  })
})
