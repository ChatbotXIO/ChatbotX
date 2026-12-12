import { NuqsTestingAdapter } from "nuqs/adapters/testing"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { useConversationFilterUrl } from "../src/features/conversations/hooks/use-conversation-filter-url"
import {
  buildConversationFilters,
  conversationFiltersKey,
  loadConversationFilterParams,
  normalizeInboxUrlFilters,
} from "../src/features/conversations/lib/conversation-filter-url"
import { listConversationsRequest } from "../src/features/conversations/schema/query"

type UrlQuery = Record<string, string>

/** Every filter the URL carries, one by one, then hand-edited combinations the list would reject. */
const URLS: Record<string, UrlQuery> = {
  none: {},
  unread: { unread: "true" },
  kind: { kind: "comment" },
  replyState: { replyState: "unreplied" },
  order: { replyState: "unreplied", order: "waitingLongest" },
  tagIds: { tagIds: "1,2" },
  tagMatch: { tagIds: "1,2", tagMatch: "any" },
  excludeTagIds: { excludeTagIds: "3" },
  untagged: { untagged: "true" },
  assignedIds: { assignedIds: "u_4,unassigned" },
  hasOrderTrue: { hasOrder: "true" },
  hasOrderFalse: { hasOrder: "false" },
  orderStatuses: { orderStatuses: "pending,shipped" },
  excludeOrderStatuses: { excludeOrderStatuses: "cancelled" },
  postIds: { postIds: "9" },
  excludePostIds: { excludePostIds: "9" },
  everything: {
    unread: "true",
    kind: "comment",
    replyState: "unreplied",
    order: "waitingLongest",
    tagIds: "1",
    tagMatch: "any",
    excludeTagIds: "2",
    assignedIds: "u_4",
    hasOrder: "true",
    orderStatuses: "pending",
    excludeOrderStatuses: "cancelled",
    postIds: "9",
    excludePostIds: "8",
  },
  contradictory: {
    untagged: "true",
    order: "waitingLongest",
    replyState: "zzz",
    hasOrder: "false",
    orderStatuses: "pending",
    tagMatch: "any",
    kind: "foo",
  },
  overlapping: { tagIds: "1", excludeTagIds: "1", untagged: "true" },
  unreadable: { tagIds: "x", assignedIds: "x_9", orderStatuses: "nope" },
}

let root: Root | null = null
let container: HTMLElement | null = null

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
})

/** The request filters the client list builds from this URL. */
const clientKey = (query: UrlQuery): string => {
  let key = ""
  const Probe = () => {
    const [filters] = useConversationFilterUrl({
      canFilterByContactInfo: true,
      hasStore: true,
    })
    key = conversationFiltersKey(buildConversationFilters({}, filters))
    return null
  }
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() =>
    root?.render(
      <NuqsTestingAdapter searchParams={query}>
        <Probe />
      </NuqsTestingAdapter>,
    ),
  )
  return key
}

/** The request filters the inbox page seeds the first page with. */
const serverKey = (query: UrlQuery): string =>
  conversationFiltersKey(
    buildConversationFilters(
      {},
      normalizeInboxUrlFilters(loadConversationFilterParams(query)),
    ),
  )

describe("inbox filters of a URL: server seed and client list", () => {
  test.each(
    Object.entries(URLS),
  )("build the same request for %s", (_name, query) => {
    expect(clientKey(query)).toBe(serverKey(query))
  })

  test.each(
    Object.entries(URLS),
  )("the request built for %s is one the list accepts", (_name, query) => {
    const filters = JSON.parse(serverKey(query))
    const parsed = listConversationsRequest.safeParse({
      workspaceId: "1",
      perPage: 20,
      cursor: "",
      ...filters,
    })
    expect(parsed.error?.issues).toBeUndefined()
  })
})

describe("the filter setter's functional form", () => {
  test("two updates in a row each start from the state the previous one left", async () => {
    let set: ReturnType<typeof useConversationFilterUrl>[1] | undefined
    const updates: string[] = []
    const Probe = () => {
      set = useConversationFilterUrl({
        canFilterByContactInfo: true,
        hasStore: true,
      })[1]
      return null
    }
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    act(() =>
      root?.render(
        <NuqsTestingAdapter
          onUrlUpdate={({ queryString }) => updates.push(queryString)}
          searchParams={{ tagIds: "1" }}
        >
          <Probe />
        </NuqsTestingAdapter>,
      ),
    )
    act(() => {
      set?.((current) => ({ ...current, unread: true }))
      set?.((current) => ({ ...current, replyState: "unreplied" }))
    })
    await vi.waitFor(() => expect(updates.length).toBeGreaterThan(0))
    const last = new URLSearchParams(updates.at(-1))
    expect(Object.fromEntries(last)).toEqual({
      tagIds: "1",
      unread: "true",
      replyState: "unreplied",
    })
  })
})
