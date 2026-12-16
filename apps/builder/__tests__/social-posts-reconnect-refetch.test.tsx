// @vitest-environment jsdom
import { QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { usePostsReconnectRefetch } from "@/features/social-posts/hooks/use-posts-reconnect-refetch"
import { orpc } from "@/lib/orpc/query"
import { makeQueryClient } from "./query-test-utils"

const realtime = vi.hoisted(() => ({ status: "connecting" }))
vi.mock("@/features/realtime/workspace-realtime-provider", () => ({
  useWorkspaceRealtimeContext: () => ({ status: realtime.status }),
}))

function Probe() {
  usePostsReconnectRefetch()
  return null
}

describe("usePostsReconnectRefetch", () => {
  const queryClient = makeQueryClient()
  let invalidate: ReturnType<typeof vi.spyOn>
  let root: Root

  const show = (status: string) => {
    realtime.status = status
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>,
      )
    })
  }
  const keys = () =>
    invalidate.mock.calls.map(([filters]: unknown[]) =>
      JSON.stringify((filters as { queryKey: unknown }).queryKey),
    )

  beforeEach(() => {
    invalidate = vi.spyOn(queryClient, "invalidateQueries")
    root = createRoot(document.createElement("div"))
  })
  afterEach(() => {
    act(() => root.unmount())
    invalidate.mockRestore()
  })

  test("reads nothing again when the socket opens at the first try", () => {
    show("connecting")
    show("open")
    expect(invalidate).not.toHaveBeenCalled()
  })

  test("reads what is waited on again once the socket is back, so a job that ended meanwhile is seen", () => {
    show("connecting")
    show("closed")
    expect(invalidate).not.toHaveBeenCalled()
    show("open")
    expect(keys()).toEqual(
      expect.arrayContaining(
        [
          orpc.socialPostsAiAPIs.privateGetMediaAPI.key(),
          orpc.socialPostsAiAPIs.privateGetPlanAPI.key(),
          orpc.socialPostsAiAPIs.privateGetPageProfileAPI.key(),
          orpc.mediaLibraryAPI.getMediaLibraryFile.key(),
          orpc.socialPostsAPIs.privateGetSocialPostAPI.key(),
        ].map((key) => JSON.stringify(key)),
      ),
    )
  })

  test("each outage is one round of reads", () => {
    show("open")
    show("closed")
    show("open")
    const once = invalidate.mock.calls.length
    show("open")
    expect(invalidate.mock.calls.length).toBe(once)
    show("closed")
    show("open")
    expect(invalidate.mock.calls.length).toBe(once * 2)
  })
})
