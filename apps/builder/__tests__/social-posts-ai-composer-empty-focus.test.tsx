// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import type { ComposerState } from "../src/features/social-posts/lib/composer-state"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  aiFilled: vi.fn(),
  ideas: vi.fn(),
  status: vi.fn(),
}))

const query = (name: string, run: (input: unknown) => unknown) => ({
  key: () => [name],
  queryOptions: ({ input, ...rest }: { input: unknown }) => ({
    ...rest,
    queryFn: () => run(input),
    queryKey: [name, input],
  }),
})

vi.mock("@/features/social-posts/hooks/use-media-processing-sync", () => ({
  useMediaProcessingSync: () => undefined,
}))
vi.mock("@/features/social-posts/components/media-status-notes", () => ({
  MediaStatusNotes: () => null,
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    channelPostManagementAPIs: {
      privateListPostTopicsAPI: query("topics", () => ({ items: [] })),
    },
    socialPostsAiAPIs: {
      privateDraftFromIdeaAPI: {
        mutationOptions: (options: Record<string, unknown>) => options,
      },
      privateGetStatusAPI: query("ai-status", () => h.status()),
      privateSuggestIdeasAPI: query("ideas", () => h.ideas()),
    },
  },
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: ({ children }: { children: React.ReactNode }) =>
    children,
}))
vi.mock("@/features/channel-posts/components/post-topic-picker", () => ({
  PostTopicBadges: () => null,
  PostTopicPicker: () => null,
}))
vi.mock("@/features/social-posts-ai/components/composer-ai-chips", () => ({
  ComposerAiChips: () => <span data-ai-chips />,
}))
vi.mock("../src/features/social-posts/components/snippet-picker", () => ({
  SnippetPicker: () => null,
}))

const { ContentEditor } = await import(
  "../src/features/social-posts/components/content-editor"
)

const state: ComposerState = {
  linkUrl: "",
  media: [],
  signatureId: null,
  targets: [
    {
      contentType: null,
      customised: false,
      destinationId: "fb",
      firstComment: "",
      media: null,
      options: {},
      parts: [],
      scheduledAt: null,
      text: "",
    },
  ],
  text: "",
  topics: [],
}

let initialText = ""
let aiText = true
let container: HTMLDivElement
let root: Root
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

const renderEditor = async () => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <ContentEditor
            aiFilled={false}
            aiText={aiText}
            canWrite={false}
            destinationProviders={new Map([["fb", "facebook"]])}
            disabled={false}
            language={null}
            maxCharacters={null}
            maxMedia={null}
            onAiFilled={h.aiFilled}
            onChange={vi.fn()}
            onLanguageChange={vi.fn()}
            signatureEnabled={false}
            state={{ ...state, text: initialText }}
            workspaceId="w1"
          />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
}

beforeEach(async () => {
  initialText = ""
  aiText = true
  h.status.mockResolvedValue({ ai: { canWrite: true } })
  h.ideas.mockResolvedValue({ ideas: [], needsBusinessDescription: false })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await renderEditor()
  await flush()
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("ContentEditor idea cards", () => {
  test("no idea is asked for until Suggest ideas is pressed, not even when the empty box is focused", async () => {
    const box = container.querySelector("textarea") as HTMLTextAreaElement
    await act(() => box.focus())
    await flush()
    await flush()

    expect(h.ideas).not.toHaveBeenCalled()

    const suggest = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Suggest ideas"),
    )
    await act(() => suggest?.click())
    await flush()

    expect(h.ideas).toHaveBeenCalledTimes(1)
  })

  test("clearing the text tells the composer the AI no longer wrote it", async () => {
    initialText = "abc"
    await renderEditor()
    const box = container.querySelector("textarea") as HTMLTextAreaElement
    await act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(box, "ab")
      box.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(h.aiFilled).not.toHaveBeenCalled()

    await act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(box, "")
      box.dispatchEvent(new Event("input", { bubbles: true }))
    })

    expect(h.aiFilled).toHaveBeenCalledWith(false)
  })
})

describe("ContentEditor when the seller writes the post themselves", () => {
  test("offers no AI writing: no idea cards and no Write it better or Change the opening", async () => {
    expect(document.body.querySelector("[data-ai-chips]")).not.toBeNull()
    aiText = false
    await renderEditor()
    await flush()

    expect(document.body.querySelector("[data-ai-chips]")).toBeNull()
    expect(document.body.textContent).not.toContain("Suggest ideas")
  })
})
