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
  approve: vi.fn(),
  push: vi.fn(),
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
    socialPostsApprovalAPIs: {
      privateApproveSocialPostAPI: mutation((input) => h.approve(input)),
    },
    socialPostsAiSeriesAPIs: {
      privateListAwaitingApprovalSocialPostsAPI: { key: () => ["awaiting"] },
    },
    socialPostsAPIs: {
      privateCountSocialPostsAPI: { key: () => ["count"] },
      privateCreateSocialPostAPI: mutation(() => {
        throw new Error("a waiting post is never created")
      }),
      privateGetSocialPostAPI: { key: () => ["get"] },
      privateListSocialPostsAPI: { key: () => ["list"] },
      privatePublishSocialPostAPI: mutation(() => null),
      privateUpdateSocialPostAPI: mutation((input) => h.update(input)),
      privateUpdateSocialPostAiStudioAPI: mutation(() => ({ aiStudio: null })),
    },
  },
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }))
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}))

const { useComposerSubmit } = await import(
  "../src/features/social-posts/hooks/use-composer-submit"
)
const { useApprovalSubmit } = await import(
  "../src/features/social-posts-ai/hooks/use-approval-submit"
)

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const SLOT = new Date("2026-12-09T02:00:00.000Z")
const LOADED_AT = new Date("2026-12-08T09:00:00.000Z")
const SAVED_AT = new Date("2026-12-08T10:00:00.000Z")
const content = { targets: [], text: "edited" } as never

const waiting = (approvalState: "expired" | "pending" | "rejected") =>
  ({
    approvalSlotAt: SLOT,
    approvalState,
    id: "p1",
    updatedAt: LOADED_AT,
  }) as never

let container: HTMLDivElement
let root: Root
let submit: ReturnType<typeof useComposerSubmit>
let approval: ReturnType<typeof useApprovalSubmit>
// The unsaved-edit guard's own `navigate`, when the screen has one.
let leaveThrough: ((href: string) => void) | undefined

const Probe = ({ post }: { post: ReturnType<typeof waiting> }) => {
  const [version, setVersion] = useState<Date | undefined>(LOADED_AT)
  submit = useComposerSubmit({
    aiFilled: false,
    language: null,
    content,
    repeat: null,
    onFilesSaved: (_saved, saved) => setVersion(saved.updatedAt),
    signatureId: null,
    socialPost: post,
    version,
    workspaceId: "w1",
  })
  approval = useApprovalSubmit({
    content,
    navigate: leaveThrough,
    onSaved: setVersion,
    socialPost: post,
    version,
    workspaceId: "w1",
  })
  return null
}
const mount = async (post: ReturnType<typeof waiting>) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <Probe post={post} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
}
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.update.mockResolvedValue({
    approvalSlotAt: SLOT,
    approvalState: "pending",
    id: "p1",
    updatedAt: SAVED_AT,
  })
  h.approve.mockResolvedValue({ id: "p1" })
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("Save draft on a post waiting for approval", () => {
  test("never clears its time (that answers 422): without a picked time nothing is sent", async () => {
    await mount(waiting("pending"))

    await act(() => {
      submit.save("draft", null)
    })
    await settle()

    expect(h.update).toHaveBeenCalledOnce()
    expect(h.update.mock.calls[0]?.[0]).toMatchObject({
      id: "p1",
      plannedAt: undefined,
    })
  })

  test("a picked time moves it", async () => {
    await mount(waiting("pending"))
    const picked = new Date("2026-12-10T02:00:00.000Z")

    await act(() => {
      submit.save("draft", picked)
    })
    await settle()

    expect(h.update.mock.calls[0]?.[0]).toMatchObject({
      plannedAt: picked.toISOString(),
    })
  })
})

describe("Approve in the composer", () => {
  test("leaves through the guard's navigate, not a plain push", async () => {
    leaveThrough = vi.fn()
    await mount(waiting("pending"))

    await act(async () => {
      await approval.approve(undefined)
    })

    expect(leaveThrough).toHaveBeenCalledWith("/space/w1/posts")
    expect(h.push).not.toHaveBeenCalled()
    leaveThrough = undefined
  })

  test("saves the edit, then approves exactly the version just saved, and leaves for the list", async () => {
    await mount(waiting("pending"))

    await act(async () => {
      await approval.approve(undefined)
    })

    expect(h.update).toHaveBeenCalledOnce()
    expect(h.update.mock.calls[0]?.[0]).toMatchObject({
      id: "p1",
      workspaceId: "w1",
    })
    expect(h.update.mock.calls[0]?.[0]).not.toHaveProperty("publish")
    // The save is bound to the version the person saw: a decision made in between is not overwritten.
    expect(h.update.mock.calls[0]?.[0]).toMatchObject({
      onlyIfUnchangedSince: "2026-12-08T09:00:00.000Z",
    })
    expect(h.approve).toHaveBeenCalledExactlyOnceWith({
      acknowledgeChanges: undefined,
      expectedUpdatedAt: SAVED_AT.toISOString(),
      id: "p1",
      scheduledAt: undefined,
      workspaceId: "w1",
    })
    expect(h.push).toHaveBeenCalledWith("/space/w1/posts")
  })

  test("a pending post approved with another minute picked is approved at that time", async () => {
    await mount(waiting("pending"))
    const picked = new Date("2026-12-10T02:00:00.000Z")

    await act(async () => {
      await approval.approve(picked)
    })

    expect(h.approve.mock.calls[0]?.[0]).toMatchObject({
      scheduledAt: picked.toISOString(),
    })
  })

  test.each([
    "expired",
    "rejected",
  ] as const)("a %s post is approved at the picked time", async (state) => {
    h.update.mockResolvedValue({
      approvalSlotAt: SLOT,
      approvalState: state,
      id: "p1",
      updatedAt: SAVED_AT,
    })
    await mount(waiting(state))
    const picked = new Date("2026-12-12T02:00:00.000Z")

    await act(async () => {
      await approval.approve(picked)
    })

    expect(h.approve.mock.calls[0]?.[0]).toMatchObject({
      scheduledAt: picked.toISOString(),
    })
  })

  test("a changed product is shown, stays on the page, and the next press acknowledges it", async () => {
    h.approve.mockRejectedValueOnce(
      new ORPCError("factsChanged", {
        data: {
          available: 1,
          newName: "Salted coffee",
          newPrice: "45000",
          oldName: "Salted coffee",
          oldPrice: "39000",
        },
        message: "changed",
        status: 409,
      }),
    )
    await mount(waiting("pending"))

    await act(async () => {
      await approval.approve(undefined)
    })

    expect(approval.facts?.newPrice).toBe("45000")
    expect(h.push).not.toHaveBeenCalled()

    await act(async () => {
      await approval.approve(undefined)
    })

    expect(h.approve).toHaveBeenLastCalledWith(
      expect.objectContaining({ acknowledgeChanges: true }),
    )
    // The second save edits the version the first one made.
    expect(h.update.mock.calls[1]?.[0]).toMatchObject({
      onlyIfUnchangedSince: SAVED_AT.toISOString(),
    })
    expect(h.push).toHaveBeenCalledWith("/space/w1/posts")
  })

  test("a refusal of the content shows its issues and approves nothing", async () => {
    h.update.mockRejectedValue(
      new ORPCError("socialPostContentInvalid", {
        data: {
          issues: [
            {
              code: "mediaTooFew",
              destinationId: "d1",
              field: "media",
              message: "needs a picture",
              targetIndex: 0,
            },
          ],
        },
        message: "invalid",
        status: 422,
      }),
    )
    await mount(waiting("pending"))

    await act(async () => {
      await approval.approve(undefined)
    })

    expect(approval.refusedIssues).toHaveLength(1)
    expect(h.approve).not.toHaveBeenCalled()
  })

  test("a background refresh of the post does not move the version: the content the editor started from is saved against it", async () => {
    await mount(waiting("pending"))
    // Someone else saved the post; the refetched props carry their version,
    // while the editor still holds the content it loaded.
    await mount({
      ...(waiting("pending") as object),
      updatedAt: new Date("2026-12-08T09:30:00.000Z"),
    } as never)

    await act(async () => {
      await approval.approve(undefined)
    })

    expect(h.update.mock.calls[0]?.[0]).toMatchObject({
      onlyIfUnchangedSince: "2026-12-08T09:00:00.000Z",
    })
  })

  test("after the editor's own save, Approve edits the version that save made", async () => {
    await mount(waiting("pending"))

    await act(() => {
      submit.save("draft", null)
    })
    await settle()
    await act(async () => {
      await approval.approve(undefined)
    })

    expect(h.update.mock.calls[1]?.[0]).toMatchObject({
      onlyIfUnchangedSince: SAVED_AT.toISOString(),
    })
  })

  test("a post decided or edited in between is not overwritten, and nothing is approved", async () => {
    h.update.mockRejectedValue(
      new ORPCError("socialPostChangedMeanwhile", {
        message: "changed",
        status: 409,
      }),
    )
    await mount(waiting("pending"))

    await act(async () => {
      await approval.approve(undefined)
    })

    expect(h.approve).not.toHaveBeenCalled()
    expect(h.push).not.toHaveBeenCalled()
  })
})
