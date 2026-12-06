// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  searchParams: { value: new URLSearchParams() },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ number: String }),
}))
vi.mock("next/navigation", () => {
  const router = { replace: mocks.replace }
  return {
    useSearchParams: () => mocks.searchParams.value,
    useRouter: () => router,
  }
})
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({
    isPending: false,
    execute: vi.fn(),
    executeAsync: vi.fn(),
  }),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/actions/rule", () => ({
  batchCreateConversionRulesAction: vi.fn(),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: { conversionsAPI: { key: () => ["conversionsAPI"] } },
}))
// Only the suggestions read is replaced: the invalidate hook under test is the real one.
vi.mock("@/features/conversions/hooks/use-conversions", async (original) => ({
  ...(await original<
    typeof import("@/features/conversions/hooks/use-conversions")
  >()),
  useDestinationRuleSuggestions: () => ({ data: undefined }),
  useBulkRuleSuggestions: () => ({ rules: [] }),
}))

const { BulkConnectResult } = await import(
  "@/features/conversions/components/bulk-connect-result"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

describe("the bulk connect result with the real invalidate hook", () => {
  let container: HTMLDivElement

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    vi.clearAllMocks()
    sessionStorage.clear()
  })

  afterEach(() => {
    container.remove()
  })

  test("invalidates and cleans the URL once although showing the result re-renders it", () => {
    mocks.searchParams.value = new URLSearchParams(
      "capiConnect=batch&connected=2&failed=1",
    )
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const root = createRoot(container)

    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ConversionsAccessProvider
            access={makeConversionsAccess({ isSuperAdmin: true })}
          >
            <BulkConnectResult onShowFailed={vi.fn()} />
          </ConversionsAccessProvider>
        </QueryClientProvider>,
      )
    })
    expect(container.textContent).toContain("conversions.bulk.result.summary")
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(mocks.replace).toHaveBeenCalledTimes(1)
    act(() => root.unmount())
  })
})
