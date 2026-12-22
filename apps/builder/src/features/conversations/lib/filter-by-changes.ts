import type { OrderStatus } from "@chatbotx.io/database/partials"
import { MAX_FILTER_INBOXES, MAX_FILTER_VALUES } from "../schema/query"
import type { InboxUrlFilters } from "./conversation-filter-url"

/**
 * The edits the Tags icon and the funnel's Assignee and Orders offer, as pure functions from the current filters to
 * the next. Each one removes whatever it would contradict, so a combination
 * the list rejects (a tag both included and excluded, `untagged` next to
 * included tags, a status both ways, statuses next to "No order") can never be
 * built from the menu; the URL normaliser enforces the same rules for links.
 */

/** Ticks or unticks `value`; a tick past `MAX_FILTER_VALUES` is ignored (the list rejects a longer array). */
const toggled = <T>(
  values: readonly T[] | undefined,
  value: T,
): T[] | undefined => {
  const current = values ?? []
  if (current.includes(value)) {
    const next = current.filter((item) => item !== value)
    return next.length > 0 ? next : undefined
  }
  return current.length >= MAX_FILTER_VALUES
    ? [...current]
    : [...current, value]
}

const without = <T>(
  values: readonly T[] | undefined,
  value: T,
): T[] | undefined => {
  const next = (values ?? []).filter((item) => item !== value)
  return next.length > 0 ? next : undefined
}

export type TagFilterSide = "include" | "exclude"

/** `tagMatch` only means something while a tag is included. */
const withTagMatchKept = (filters: InboxUrlFilters): InboxUrlFilters => ({
  ...filters,
  tagMatch: filters.tagIds ? filters.tagMatch : undefined,
})

/** Ticks or unticks a tag on one side; ticking it takes it off the other side and ends "No tags". */
export const toggleTag = (
  filters: InboxUrlFilters,
  side: TagFilterSide,
  tagId: string,
): InboxUrlFilters =>
  withTagMatchKept(
    side === "include"
      ? {
          ...filters,
          tagIds: toggled(filters.tagIds, tagId),
          excludeTagIds: without(filters.excludeTagIds, tagId),
          untagged: undefined,
        }
      : {
          ...filters,
          tagIds: without(filters.tagIds, tagId),
          excludeTagIds: toggled(filters.excludeTagIds, tagId),
        },
  )

/** "No tags" excludes every included tag: nothing can be both untagged and tagged. */
export const setUntagged = (
  filters: InboxUrlFilters,
  isUntagged: boolean,
): InboxUrlFilters => ({
  ...filters,
  untagged: isUntagged ? true : undefined,
  ...(isUntagged ? { tagIds: undefined, tagMatch: undefined } : {}),
})

export const setTagMatch = (
  filters: InboxUrlFilters,
  tagMatch: NonNullable<InboxUrlFilters["tagMatch"]>,
): InboxUrlFilters => ({
  ...filters,
  tagMatch: tagMatch === "any" ? "any" : undefined,
})

/** "Has order" / "No order" / either; "No order" cannot be asked together with a status to include. */
export const setHasOrder = (
  filters: InboxUrlFilters,
  hasOrder: boolean | undefined,
): InboxUrlFilters => ({
  ...filters,
  hasOrder,
  ...(hasOrder === false ? { orderStatuses: undefined } : {}),
})

export type OrderStatusSide = "include" | "exclude"

/** Ticks or unticks a status on one side; ticking it takes it off the other side. */
export const toggleOrderStatus = (
  filters: InboxUrlFilters,
  side: OrderStatusSide,
  status: OrderStatus,
): InboxUrlFilters => {
  if (side === "exclude") {
    return {
      ...filters,
      orderStatuses: without(filters.orderStatuses, status),
      excludeOrderStatuses: toggled(filters.excludeOrderStatuses, status),
    }
  }
  // "No order" cannot also require an order in a status.
  if (filters.hasOrder === false) {
    return filters
  }
  return {
    ...filters,
    orderStatuses: toggled(filters.orderStatuses, status),
    excludeOrderStatuses: without(filters.excludeOrderStatuses, status),
  }
}

export const toggleAssignee = (
  filters: InboxUrlFilters,
  assigneeId: string,
): InboxUrlFilters => ({
  ...filters,
  assignedIds: toggled(filters.assignedIds, assigneeId),
})

/** The funnel's Inbox field: the chosen inboxes, or none for every inbox. */
export const setInboxIds = (
  filters: InboxUrlFilters,
  inboxIds: readonly string[],
): InboxUrlFilters => ({
  ...filters,
  inboxIds: inboxIds.length > 0 ? [...inboxIds] : undefined,
})

/**
 * Adds one inbox to the funnel's Inbox field and keeps every inbox already
 * chosen. Already chosen or a full field (`MAX_FILTER_INBOXES`) changes
 * nothing: a longer list fails the URL check, which would drop them all.
 */
export const addInboxId = (
  filters: InboxUrlFilters,
  inboxId: string,
): InboxUrlFilters => {
  const chosen = filters.inboxIds ?? []
  if (chosen.includes(inboxId) || chosen.length >= MAX_FILTER_INBOXES) {
    return filters
  }
  return setInboxIds(filters, [...chosen, inboxId])
}
