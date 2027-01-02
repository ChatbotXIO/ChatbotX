// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"
import { CustomerIssues } from "@/features/conversation-intelligence/components/customer-issues"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    conversationIntelligenceAPI: {
      getCapabilities: {
        queryOptions: () => ({
          queryKey: ["capabilities"],
          queryFn: () => ({ canEdit: false, canVerify: false }),
        }),
      },
      listIssues: { key: ({ input }: { input: object }) => ["issues", input] },
    },
  },
}))
vi.mock("@/features/conversation-intelligence/components/issue-editor", () => ({
  IssueEditor: () => null,
}))
vi.mock(
  "@/features/conversation-intelligence/components/evidence-links",
  () => ({ EvidenceLinks: () => null }),
)
const listIssues = vi.hoisted(() => vi.fn())
vi.mock("@/lib/orpc/orpc", () => ({
  client: { conversationIntelligenceAPI: { listIssues } },
}))

test("show all continues through immediately resolved pages and counts only visible issues", async () => {
  const cursors: (string | undefined)[] = []
  listIssues.mockImplementation(({ section, before }) => {
    if (section === "commitments") {
      return Promise.resolve({ commitments: [], nextCommitmentsCursor: null })
    }
    cursors.push(before)
    const id = before ?? "3"
    const issue = {
      id,
      title: id,
      priority: "MEDIUM",
      state: "OPEN",
      outcome: id === "1" ? "RESOLVED" : "UNKNOWN",
      occurrenceCount: 1,
    }
    // A page may have no readable evidence but still supply a cursor.
    return Promise.resolve({
      items: id === "2" ? [] : [issue],
      nextCursor: id === "1" ? null : String(Number(id) - 1),
    })
  })
  const client = new QueryClient()
  const node = document.createElement("div")
  const root = createRoot(node)
  vi.useFakeTimers()
  try {
    await act(() => {
      root.render(
        <QueryClientProvider client={client}>
          <CustomerIssues
            conversationId="1"
            onSelect={() => undefined}
            selected={null}
            workspaceId="2"
          />
        </QueryClientProvider>,
      )
    })
    const flushPage = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(10)
      })
    await flushPage()
    await flushPage()
    expect(cursors).toEqual([undefined])
    expect(node.textContent).toContain("issues (≥1)")
    const showAll = Array.from(node.querySelectorAll("button")).find(
      (button) => button.textContent === "allIssues",
    )
    if (!showAll) {
      throw new Error("Missing show all button")
    }
    await act(() => showAll.click())
    await flushPage()
    await flushPage()
    expect(cursors).toEqual([undefined, "2", "1"])
    expect(node.textContent).toContain("issues (2)")
    expect(node.textContent).toContain("openIssues · 1")
    expect(node.textContent).toContain("resolvedIssues (1)")
    expect(node.textContent).not.toContain("allIssues")
  } finally {
    act(() => root.unmount())
    client.clear()
    vi.useRealTimers()
  }
})
