// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  create: vi.fn(),
  publish: vi.fn(),
  push: vi.fn(),
  toastError: vi.fn(),
  update: vi.fn(),
}))

const mutation = (run: (input: unknown) => unknown) => ({
  mutationOptions: (options: Record<string, unknown>) => ({
    ...options,
    mutationFn: (input: unknown) => run(input),
  }),
})

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAPIs: {
      privateCreateSocialPostAPI: mutation((input) => h.create(input)),
      privatePublishSocialPostAPI: mutation((input) => h.publish(input)),
      privateUpdateSocialPostAPI: mutation((input) => h.update(input)),
      privateUpdateSocialPostAiStudioAPI: mutation(() => ({ aiStudio: null })),
    },
  },
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }))
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: h.toastError, success: vi.fn() }),
}))
vi.mock("../src/features/social-posts/lib/invalidate-social-post", () => ({
  invalidateSocialPost: () => Promise.resolve(),
}))

const { useComposerSubmit } = await import(
  "../src/features/social-posts/hooks/use-composer-submit"
)

const LOADED = new Date("2026-12-15T09:00:00.000Z")
const SAVED = new Date("2026-12-15T09:05:00.000Z")
const changedElsewhere = () =>
  new ORPCError("socialPostChangedMeanwhile", { status: 409 })

let container: HTMLDivElement
let root: Root
let submit: ReturnType<typeof useComposerSubmit>

const Probe = ({ postId }: { postId: string | undefined }) => {
  const [version, setVersion] = useState<Date | undefined>(
    postId ? LOADED : undefined,
  )
  submit = useComposerSubmit({
    aiFilled: false,
    language: null,
    content: { targets: [], text: "mine" } as never,
    onFilesSaved: (_saved, post) => setVersion(post.updatedAt),
    repeat: null,
    signatureId: null,
    socialPost: postId ? ({ id: postId } as never) : undefined,
    version,
    workspaceId: "w1",
  })
  return null
}
const mount = (postId?: string) =>
  act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <Probe postId={postId} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
const press = (run: () => void) =>
  act(async () => {
    run()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.create.mockResolvedValue({ id: "77", updatedAt: SAVED })
  h.publish.mockImplementation(({ id }) => ({ id, updatedAt: SAVED }))
  h.update.mockResolvedValue({ id: "p1", updatedAt: SAVED })
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.resetAllMocks()
})

describe("a new post", () => {
  test("is created with one key, whatever button is pressed again after a lost answer", async () => {
    h.create.mockRejectedValue(new TypeError("Failed to fetch"))
    await mount()

    await press(() => submit.save("now"))
    await press(() => submit.save("now"))
    await press(() =>
      submit.schedule(new Date("2026-12-20T09:00:00.000Z"), "UTC"),
    )
    await press(() => submit.enqueue("next"))

    const keys = h.create.mock.calls.map(([input]) => input.idempotencyKey)
    expect(keys).toHaveLength(4)
    expect(keys[0]).toEqual(expect.any(String))
    expect(new Set(keys).size).toBe(1)
    expect(h.toastError).toHaveBeenCalledWith(messages.composer.connectionLost)
  })

  test("that an earlier press saved with other content offers to open it", async () => {
    h.create.mockRejectedValue(
      new ORPCError("socialPostKeyConflict", {
        data: { socialPostId: "77" },
        status: 409,
      }),
    )
    await mount()

    await press(() => submit.save("now"))

    const [text, options] = h.toastError.mock.calls[0] ?? []
    expect(text).toBe(messages.composer.alreadySaved)
    options.action.onClick()
    expect(h.push).toHaveBeenCalledWith("/space/w1/posts/77/edit")
  })

  test("is stored as a draft, then published", async () => {
    await mount()

    await press(() => submit.save("now"))

    expect(h.create.mock.calls[0]?.[0]).not.toHaveProperty("publish")
    expect(h.publish).toHaveBeenCalledWith({ id: "77", workspaceId: "w1" })
    expect(h.push).toHaveBeenCalledWith("/space/w1/posts")
  })

  test("whose publish is refused reopens as its draft: nothing typed is lost or made twice", async () => {
    h.publish.mockRejectedValue(
      new ORPCError("postMessageQuotaExceeded", { status: 429 }),
    )
    await mount()

    await press(() => submit.save("now"))

    expect(h.toastError).toHaveBeenCalledWith(
      messages.composer.postMessageQuotaExceeded,
    )
    expect(h.push).toHaveBeenCalledWith("/space/w1/posts/77/edit")
  })

  test("that is scheduled opens the scheduled list", async () => {
    await mount()

    await press(() =>
      submit.schedule(new Date("2026-12-20T09:00:00.000Z"), "UTC"),
    )

    expect(h.push).toHaveBeenCalledWith("/space/w1/posts?show=scheduled")
  })
})

describe("an open post", () => {
  test("is saved only over the version this editor holds, which each save moves", async () => {
    await mount("p1")

    await press(() => submit.save("draft"))
    await press(() => submit.save("draft"))

    expect(
      h.update.mock.calls.map(([input]) => input.onlyIfUnchangedSince),
    ).toEqual([LOADED, SAVED])
    expect(submit.changedElsewhere).toBeNull()
  })

  test("goes on from the stored version when only its publish was refused", async () => {
    h.publish.mockRejectedValueOnce(
      new ORPCError("postMessageQuotaExceeded", { status: 429 }),
    )
    await mount("p1")

    await press(() => submit.save("now"))
    await press(() => submit.save("now"))

    expect(h.update.mock.calls[1]?.[0].onlyIfUnchangedSince).toEqual(SAVED)
    expect(h.push).toHaveBeenCalledExactlyOnceWith("/space/w1/posts")
  })

  test("changed elsewhere asks instead of overwriting or showing an error", async () => {
    h.update.mockRejectedValue(changedElsewhere())
    await mount("p1")

    await press(() => submit.save("now"))

    expect(submit.changedElsewhere).not.toBeNull()
    expect(h.toastError).not.toHaveBeenCalled()
    expect(h.update).toHaveBeenCalledOnce()

    await press(() => submit.changedElsewhere?.dismiss())
    expect(submit.changedElsewhere).toBeNull()
    expect(h.update).toHaveBeenCalledOnce()
  })

  test("is saved over the other edit, with the same action, once the person says so", async () => {
    h.update.mockRejectedValueOnce(changedElsewhere())
    await mount("p1")
    await press(() => submit.save("now"))

    await press(() => submit.changedElsewhere?.overwrite())

    expect(h.update.mock.calls[1]?.[0]).toMatchObject({
      id: "p1",
      onlyIfUnchangedSince: undefined,
      text: "mine",
    })
    expect(h.publish).toHaveBeenCalledOnce()
    expect(submit.changedElsewhere).toBeNull()
  })
})
