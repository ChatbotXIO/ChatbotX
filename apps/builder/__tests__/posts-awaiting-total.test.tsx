// @vitest-environment jsdom

import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeEach, describe, expect, test, vi } from "vitest"

const h = vi.hoisted(() => ({
  results: {} as Record<string, unknown>,
}))

vi.mock("@tanstack/react-query", () => ({
  useInfiniteQuery: (options: { state: string }) => h.results[options.state],
  useMutation: () => ({}),
  useQueryClient: () => ({}),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAiSeriesAPIs: {
      privateListAwaitingApprovalSocialPostsAPI: {
        infiniteOptions: ({
          input,
        }: {
          input: (cursor: undefined) => { state: string }
        }) => ({ state: input(undefined).state }),
      },
    },
  },
}))
vi.mock("@/features/realtime/use-workspace-realtime-events", () => ({
  useWorkspaceRealtimeEvents: () => undefined,
}))
vi.mock("@chatbotx.io/ui/hooks/use-debounced-callback", () => ({
  useDebouncedCallback: (callback: () => void) => callback,
}))

const { useAwaitingTotal } = await import(
  "../src/features/social-posts-ai/hooks/use-approval"
)

const page = (count: number) => ({
  pages: [{ items: Array.from({ length: count }, () => ({})) }],
})
const result = (overrides: Record<string, unknown>) => ({
  data: undefined,
  hasNextPage: false,
  isError: false,
  isPending: false,
  refetch: vi.fn(),
  ...overrides,
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const readTotal = async () => {
  let total: ReturnType<typeof useAwaitingTotal> | undefined
  const Probe = () => {
    total = useAwaitingTotal("1")
    return null
  }
  const container = document.createElement("div")
  const root = createRoot(container)
  await act(() => root.render(<Probe />))
  await act(() => root.unmount())
  return total as ReturnType<typeof useAwaitingTotal>
}

beforeEach(() => {
  h.results = {}
})

describe("useAwaitingTotal", () => {
  test("a read that failed with nothing to show is an error", async () => {
    h.results = {
      expired: result({ data: page(0) }),
      pending: result({ isError: true }),
    }
    const total = await readTotal()

    expect(total.isError).toBe(true)
  })

  test("a background refetch error with cached pages is not an error", async () => {
    h.results = {
      expired: result({ data: page(1) }),
      pending: result({ data: page(2), isError: true }),
    }
    const total = await readTotal()

    expect(total.isError).toBe(false)
    expect(total.count).toBe(3)
  })
})
