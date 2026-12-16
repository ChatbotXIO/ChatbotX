// @vitest-environment jsdom

import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { ComposerPost } from "../src/features/social-posts/lib/composer-state"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({ move: vi.fn() }))

vi.mock("@/lib/orpc/query", () => {
  const mutation = (run: (input: unknown) => unknown) => ({
    mutationOptions: (options: Record<string, unknown>) => ({
      ...options,
      mutationFn: run,
    }),
  })
  return {
    orpc: {
      socialPostsAPIs: {
        privateListSocialPostsAPI: { key: () => ["list"] },
        privateRescheduleSocialPostAPI: mutation((input) => h.move(input)),
        privateUnscheduleSocialPostAPI: mutation(() => null),
      },
    },
  }
})
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))
vi.mock("../src/features/social-posts/lib/social-post-query-keys", () => ({
  socialPostListQueryKeys: () => [["other"]],
}))

const { useReschedule } = await import(
  "../src/features/social-posts/hooks/use-reschedule"
)

type ListData = InfiniteData<{ items: ComposerPost[] }>

const FIRST = new Date("2026-12-20T09:00:00.000Z")
const post = {
  id: "p1",
  status: "scheduled",
  targets: [{ id: "t1", scheduledAt: FIRST, status: "pending" }],
} as unknown as ComposerPost

const client = makeQueryClient()
const timeShown = () =>
  client.getQueryData<ListData>(["list"])?.pages[0]?.items[0]?.targets[0]
    ?.scheduledAt

let container: HTMLDivElement
let root: Root
let reschedule: ReturnType<typeof useReschedule>["reschedule"]
const Probe = () => {
  reschedule = useReschedule("w1", "UTC").reschedule
  return null
}
const move = (at: string) =>
  act(async () => {
    reschedule({
      at: new Date(at),
      kind: "schedule",
      postId: "p1",
      targetId: "t1",
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

beforeEach(() => {
  container = document.createElement("div")
  root = createRoot(container)
})
afterEach(() => act(() => root.unmount()))

test("two quick moves that are both refused put back the time before the first one", async () => {
  const refusals: ((error: Error) => void)[] = []
  h.move.mockImplementation(
    () => new Promise((_resolve, reject) => refusals.push(reject)),
  )
  client.setQueryData(["list"], { pageParams: [], pages: [{ items: [post] }] })
  await act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    )
  })

  await move("2026-12-21T09:00:00.000Z")
  await move("2026-12-22T09:00:00.000Z")
  expect(timeShown()).toEqual(new Date("2026-12-22T09:00:00.000Z"))

  // The later move is refused first, then the earlier one.
  for (const refuse of refusals.toReversed()) {
    await act(async () => {
      refuse(new Error("refused"))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
  expect(timeShown()).toEqual(FIRST)
})
