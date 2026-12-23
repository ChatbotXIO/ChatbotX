// @vitest-environment jsdom

import { TooltipProvider } from "@chatbotx.io/ui/components/ui/tooltip"
import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  files: new Map<string, unknown>(),
  handlers: [] as Record<string, (event: unknown) => void>[],
  retry: vi.fn(),
}))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    mediaLibraryAPI: {
      getMediaLibraryFile: {
        key: () => ["file"],
        queryOptions: ({ input }: { input: { fileId: string } }) => ({
          queryFn: () => h.files.get(input.fileId),
          queryKey: ["file", input.fileId],
        }),
      },
      retryMediaLibraryFileProcessing: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: (input: unknown) => h.retry(input),
        }),
      },
    },
  },
}))
vi.mock("@/features/realtime/use-workspace-realtime-events", () => ({
  useWorkspaceRealtimeEvents: (
    handlers: Record<string, (event: unknown) => void>,
  ) => {
    h.handlers.push(handlers)
  },
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: ({ children }: { children: React.ReactNode }) =>
    children,
}))

const { MediaStatusNotes } = await import(
  "../src/features/social-posts/components/media-status-notes"
)
const { ComposerFooter } = await import(
  "../src/features/social-posts/components/composer-footer"
)
const { useMediaProcessingSync } = await import(
  "../src/features/social-posts/hooks/use-media-processing-sync"
)

const W = "ws-1"
const media = (overrides: Record<string, unknown> = {}) => ({
  id: "f-1",
  kind: "video" as const,
  mimeType: "video/quicktime",
  name: "clip.mov",
  status: "processing" as const,
  url: "https://cdn.example.com/clip.mov",
  ...overrides,
})

let container: HTMLDivElement
let root: Root

const render = async (ui: React.ReactNode) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <TooltipProvider>{ui}</TooltipProvider>
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
}

beforeEach(() => {
  h.files.clear()
  h.handlers.length = 0
  h.retry.mockReset()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("MediaStatusNotes", () => {
  test("says a video is being optimized, in place, and a ready file says nothing", async () => {
    await render(
      <MediaStatusNotes
        disabled={false}
        media={[media(), media({ id: "f-2", status: "ready" })]}
        onChange={vi.fn()}
        workspaceId={W}
      />,
    )

    expect(container.textContent).toContain("Optimizing video…")
    expect(container.querySelectorAll("li")).toHaveLength(1)
  })

  test("an image says image", async () => {
    await render(
      <MediaStatusNotes
        disabled={false}
        media={[media({ kind: "image" })]}
        onChange={vi.fn()}
        workspaceId={W}
      />,
    )

    expect(container.textContent).toContain("Optimizing image…")
  })

  test("a file that can never be read offers another file, not a retry", async () => {
    await render(
      <MediaStatusNotes
        disabled={false}
        media={[media({ status: "failed", statusReason: "unreadable" })]}
        onChange={vi.fn()}
        workspaceId={W}
      />,
    )

    expect(container.textContent).toContain("Can't read this video")
    expect(container.textContent).toContain("Upload another video")
    expect(container.textContent).not.toContain("Try again")
  })

  test("a timeout can be tried again, and the file goes back to processing", async () => {
    h.retry.mockResolvedValue({})
    const onChange = vi.fn()
    await render(
      <MediaStatusNotes
        disabled={false}
        media={[media({ status: "failed", statusReason: "timeout" })]}
        onChange={onChange}
        workspaceId={W}
      />,
    )
    const retry = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Try again"),
    )

    await act(async () => retry?.click())

    expect(h.retry).toHaveBeenCalledWith({ fileId: "f-1", workspaceId: W })
    expect(onChange).toHaveBeenCalledWith([
      expect.objectContaining({ id: "f-1", status: "processing" }),
    ])
  })
})

describe("the footer while a file is optimized", () => {
  test("Publish now stays usable and says the original is posted if it is not ready", async () => {
    const onPublish = vi.fn()
    await render(
      <ComposerFooter
        approval={null}
        cancelHref="/posts"
        canSave
        fillAction={null}
        footerNote={null}
        isPromptDraft={false}
        isSaving={false}
        onPublish={onPublish}
        onSaveDraft={vi.fn()}
        onSchedule={vi.fn()}
        processingKind="video"
        publishDisabled={false}
        refusedCount={0}
        reviewCount={0}
        scheduleDisabled={false}
        scheduleLabel={null}
      />,
    )

    expect(container.textContent).toContain("original video")
    const publish = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Publish now"),
    )
    await act(async () => publish?.click())
    expect(onPublish).toHaveBeenCalled()
  })
})

const Sync = ({
  media: files,
  onChange,
  targets = [],
}: {
  media: ReturnType<typeof media>[]
  onChange: (changes: { media?: unknown[]; targets?: unknown[] }) => void
  targets?: {
    destinationId: string
    media: ReturnType<typeof media>[] | null
  }[]
}) => {
  useMediaProcessingSync({
    onChange,
    state: { media: files, targets: targets as never },
    workspaceId: W,
  })
  return null
}

describe("useMediaProcessingSync", () => {
  test("a settled file takes its new state and its converted address", async () => {
    h.files.set("f-1", {
      id: "f-1",
      mimeType: "video/mp4",
      status: "ready",
      statusReason: null,
      url: "https://cdn.example.com/converted.mp4",
    })
    const onChange = vi.fn()

    await render(<Sync media={[media()]} onChange={onChange} />)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    expect(onChange).toHaveBeenCalledWith({
      media: [
        expect.objectContaining({
          mimeType: "video/mp4",
          status: "ready",
          url: "https://cdn.example.com/converted.mp4",
        }),
      ],
      targets: [],
    })
  })

  test("a file still processing changes nothing, and a ready file is not read", async () => {
    h.files.set("f-1", { id: "f-1", status: "processing" })
    const onChange = vi.fn()

    await render(
      <Sync
        media={[media(), media({ id: "f-2", status: "ready" })]}
        onChange={onChange}
      />,
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    expect(onChange).not.toHaveBeenCalled()
  })

  test("a destination's own file settles too", async () => {
    h.files.set("f-9", {
      id: "f-9",
      mimeType: "video/mp4",
      status: "ready",
      statusReason: null,
      url: "https://cdn.example.com/own.mp4",
    })
    const onChange = vi.fn()

    await render(
      <Sync
        media={[]}
        onChange={onChange}
        targets={[
          { destinationId: "d1", media: [media({ id: "f-9" })] },
          { destinationId: "d2", media: null },
        ]}
      />,
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    expect(onChange).toHaveBeenCalledWith({
      media: [],
      targets: [
        {
          destinationId: "d1",
          media: [
            expect.objectContaining({
              status: "ready",
              url: "https://cdn.example.com/own.mp4",
            }),
          ],
        },
        { destinationId: "d2", media: null },
      ],
    })
  })
})
