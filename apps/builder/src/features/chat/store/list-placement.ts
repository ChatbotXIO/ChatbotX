import type { InboxListOrder } from "@chatbotx.io/database/partials"
import { compareInboxRows } from "@/features/conversations/lib/inbox-list-order"
import type {
  ListConversationItemResource,
  ListConversationsResponse,
} from "@/features/conversations/schema/resource"

/**
 * Adds `incoming` rows to `list` at the places the list's order gives them,
 * without moving any row already there: each one goes right after the last
 * loaded row that sorts before it.
 */
export const insertByOrder = (
  list: ListConversationsResponse["data"],
  incoming: ListConversationsResponse["data"],
  order: InboxListOrder,
): ListConversationsResponse["data"] => {
  const compare = compareInboxRows(order)
  const merged = [...list]
  for (const row of [...incoming].sort(compare)) {
    const index = merged.findLastIndex((item) => compare(item, row) < 0)
    merged.splice(index + 1, 0, row)
  }
  return merged
}

/**
 * Takes the rows with these ids out of `list` and puts them back where the
 * order places them; every other row keeps its position.
 */
export const replaceByOrder = (
  list: ListConversationsResponse["data"],
  ids: ReadonlySet<string>,
  order: InboxListOrder,
): ListConversationsResponse["data"] =>
  insertByOrder(
    list.filter(({ id }) => !ids.has(id)),
    list.filter(({ id }) => ids.has(id)),
    order,
  )

/**
 * Swaps in the changed copies of rows. Only a row whose own sort key changed
 * is placed again by the order; a row whose key stayed keeps its position, so a
 * pinned row (the open one, a surfaced one) is never pulled along.
 */
export const placeChangedRows = (
  list: ListConversationsResponse["data"],
  changed: ReadonlyMap<string, ListConversationItemResource>,
  order: InboxListOrder,
): ListConversationsResponse["data"] => {
  const compare = compareInboxRows(order)
  const reKeyed = new Set<string>()
  const replaced = list.map((item) => {
    const next = changed.get(item.id)
    if (!next) {
      return item
    }
    if (compare(item, next) !== 0) {
      reKeyed.add(item.id)
    }
    return next
  })
  return reKeyed.size === 0
    ? replaced
    : replaceByOrder(replaced, reKeyed, order)
}

/**
 * The rows of a page not yet loaded: the first page follows the rows kept
 * across a reset (the open one stays on top); a deeper page goes where the
 * order puts each row, so rows that advanced meanwhile keep their relative
 * positions.
 */
export const addPageRows = (
  current: ListConversationsResponse["data"],
  incoming: ListConversationsResponse["data"],
  order: InboxListOrder,
  isFirstPage: boolean,
): ListConversationsResponse["data"] => {
  const existingIds = new Set(current.map((conversation) => conversation.id))
  const fresh = incoming.filter(
    (conversation) => !existingIds.has(conversation.id),
  )
  return isFirstPage
    ? [...current, ...fresh]
    : insertByOrder(current, fresh, order)
}
/**
 * Moves `conversation` to index 0 (replacing any stale copy). The active
 * conversation gets no special treatment: it only reaches the top when it
 * has activity of its own or is opened from the URL, so a message on another
 * conversation lands above it exactly as it does on the server.
 */
export const moveConversationToTop = (
  list: ListConversationsResponse["data"],
  conversation: ListConversationItemResource,
): ListConversationsResponse["data"] => [
  conversation,
  ...list.filter((item) => item.id !== conversation.id),
]

/**
 * Puts an updated row where the list's order puts it. `recentActivity` is "the
 * row with news goes on top"; any other order is decided by its own sort keys
 * (a customer who writes again goes to the end of `waitingLongest`, not the
 * front), exactly as the server sorts, and a row whose key did not change
 * stays where it is.
 */
export const placeConversation = (
  list: ListConversationsResponse["data"],
  conversation: ListConversationItemResource,
  order: InboxListOrder,
): ListConversationsResponse["data"] =>
  order === "recentActivity"
    ? moveConversationToTop(list, conversation)
    : placeChangedRows(list, new Map([[conversation.id, conversation]]), order)
