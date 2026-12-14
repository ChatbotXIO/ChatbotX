import {
  type ContactActivityAdProvider,
  type ContactActivityMatch,
  type InboxPostSourceMode,
  type InboxSourceRelation,
  impliedInboxKinds,
} from "@chatbotx.io/database/partials"
import {
  isPrivateReplyDm,
  MAX_ALL_MATCH_VALUES,
  MAX_FILTER_VALUES,
} from "../schema/query"
import {
  type InboxUrlFilters,
  NO_COMMENT_OPTION,
} from "./conversation-filter-url"

type ListKind = NonNullable<InboxUrlFilters["kind"]>

export const SOURCE_TABS = ["posts", "ads", "website"] as const
export type SourceTab = (typeof SOURCE_TABS)[number]

/** An ad is named by its id or by its platform, never both (the list refuses it). */
export type AdChoice = "adIds" | "adProviders"

/** What the Ads tab sets: absent when no ad filter is on. */
const NO_AD_FILTER = {
  adIds: undefined,
  adProviders: undefined,
  adMatch: undefined,
  adRelation: undefined,
} as const satisfies Partial<InboxUrlFilters>

const NO_WEBSITE_FILTER = {
  websiteUrls: undefined,
  websiteParams: undefined,
  websiteMatch: undefined,
  websiteRelation: undefined,
} as const satisfies Partial<InboxUrlFilters>

/**
 * The source filters that only look at direct conversations (the customer's
 * chat): ads, web pages and "Messages from comments". Spread to switch them
 * off.
 */
const NO_DIRECT_SOURCE = {
  postSourceMode: undefined,
  ...NO_AD_FILTER,
  ...NO_WEBSITE_FILTER,
} as const satisfies Partial<InboxUrlFilters>

/**
 * What showing the direct conversations leaves behind: the Comments options
 * and the post filters that name comment threads go; "Messages from comments"
 * keeps its posts, because they are direct filters.
 */
const toDirect = (filters: InboxUrlFilters): InboxUrlFilters => ({
  kind: "direct",
  recommendation: undefined,
  ...NO_COMMENT_OPTION,
  postIds: isPrivateReplyDm(filters) ? filters.postIds : undefined,
  excludePostIds: undefined,
})

/**
 * Comments, Messages and Reviews exclude each other. Each has options of its
 * own (the Comments markers, the provider AI state, the source filters of ads and web
 * pages, the review's recommendation) that mean nothing under the others, and
 * a post filter names comment threads unless it is "Messages from comments",
 * so a change of kind clears what no longer fits. A review thread is neither a
 * chat nor a post thread, so Reviews keeps no direct-only and no comment-only
 * filter either. Turning the kind off clears every side.
 */
export const withKind = (
  filters: InboxUrlFilters,
  kind: ListKind | undefined,
): InboxUrlFilters => {
  if (kind === "direct") {
    return { ...filters, ...toDirect(filters), aiState: undefined }
  }
  return {
    ...filters,
    kind,
    recommendation: kind === "review" ? filters.recommendation : undefined,
    ...NO_COMMENT_OPTION,
    ...NO_DIRECT_SOURCE,
    aiState: undefined,
    providerAiState: undefined,
    postIds:
      kind === "comment" && !isPrivateReplyDm(filters)
        ? filters.postIds
        : undefined,
    excludePostIds: kind === "comment" ? filters.excludePostIds : undefined,
  }
}

/** The draft of the Source popover: one value per control, read from the applied filters and applied by tab. */
export type SourceDraft = {
  postMode: InboxPostSourceMode
  postIds: string[]
  adChoice: AdChoice
  adIds: string[]
  adProviders: ContactActivityAdProvider[]
  adMatch: ContactActivityMatch
  adRelation: InboxSourceRelation
  websiteUrls: string[]
  websiteParams: string[]
  websiteMatch: ContactActivityMatch
  websiteRelation: InboxSourceRelation
}

export const draftOf = (filters: InboxUrlFilters): SourceDraft => ({
  postMode: filters.postSourceMode ?? "commentThread",
  postIds: filters.postIds ?? filters.excludePostIds ?? [],
  adChoice: filters.adProviders ? "adProviders" : "adIds",
  adIds: filters.adIds ?? [],
  adProviders: filters.adProviders ?? [],
  adMatch: filters.adMatch ?? "any",
  adRelation: filters.adRelation ?? "touch",
  websiteUrls: filters.websiteUrls ?? [],
  websiteParams: filters.websiteParams ?? [],
  websiteMatch: filters.websiteMatch ?? "any",
  websiteRelation: filters.websiteRelation ?? "touch",
})

/** How many values a tab holds in the applied filters: the badge on the tab. */
export const appliedValueCount = (
  filters: InboxUrlFilters,
  tab: SourceTab,
): number => {
  switch (tab) {
    case "posts":
      return (filters.postIds ?? filters.excludePostIds ?? []).length
    case "ads":
      return (filters.adIds ?? filters.adProviders ?? []).length
    case "website":
      return (
        (filters.websiteUrls?.length ?? 0) +
        (filters.websiteParams?.length ?? 0)
      )
    default:
      return 0
  }
}

/** The tab the popover opens on: the first one that carries an applied filter. */
export const initialTab = (filters: InboxUrlFilters): SourceTab =>
  SOURCE_TABS.find((tab) => appliedValueCount(filters, tab) > 0) ?? "posts"

/** Whether any tab carries an applied filter: the Source icon is lit. */
export const hasSourceFilter = (filters: InboxUrlFilters): boolean =>
  SOURCE_TABS.some((tab) => appliedValueCount(filters, tab) > 0)

/** How many values a tab's draft holds. */
export const draftValueCount = (draft: SourceDraft, tab: SourceTab): number => {
  switch (tab) {
    case "posts":
      return draft.postIds.length
    case "ads":
      return (draft.adChoice === "adIds" ? draft.adIds : draft.adProviders)
        .length
    case "website":
      return draft.websiteUrls.length + draft.websiteParams.length
    default:
      return 0
  }
}

/** Most values a match allows: "all of them" costs a probe per value, so it is capped far below "any". */
export const valueLimit = (match: ContactActivityMatch): number =>
  match === "all" ? MAX_ALL_MATCH_VALUES : MAX_FILTER_VALUES

/**
 * Applies the Posts tab. "Comments" mode filters the comment threads of the
 * posts (or all but them, with `exclude`) and turns off what only exists for
 * direct conversations; "Messages from comments" filters the direct
 * conversations of customers who got a private reply from them and turns off
 * what only exists for comments. No posts clears the post filter whichever
 * mode it was in.
 */
export const applyPostsDraft = (
  filters: InboxUrlFilters,
  draft: SourceDraft,
  side: "include" | "exclude",
): InboxUrlFilters => {
  if (draft.postIds.length === 0) {
    return {
      ...filters,
      postIds: undefined,
      excludePostIds: undefined,
      postSourceMode: undefined,
    }
  }
  if (draft.postMode === "privateReplyDm") {
    return {
      ...filters,
      ...toDirect(filters),
      postSourceMode: "privateReplyDm",
      postIds: draft.postIds,
    }
  }
  return {
    ...filters,
    ...NO_DIRECT_SOURCE,
    aiState: undefined,
    providerAiState: undefined,
    kind: "comment",
    recommendation: undefined,
    postIds: side === "include" ? draft.postIds : undefined,
    excludePostIds: side === "exclude" ? draft.postIds : undefined,
  }
}

/** Applies the Ads tab: the chosen ads or platforms, with their match and relation; none clears it. */
export const applyAdsDraft = (
  filters: InboxUrlFilters,
  draft: SourceDraft,
): InboxUrlFilters => {
  if (draftValueCount(draft, "ads") === 0) {
    return { ...filters, ...NO_AD_FILTER }
  }
  return {
    ...filters,
    ...toDirect(filters),
    adIds: draft.adChoice === "adIds" ? draft.adIds : undefined,
    adProviders:
      draft.adChoice === "adProviders" ? draft.adProviders : undefined,
    adMatch: draft.adMatch,
    adRelation: draft.adRelation,
  }
}

/** Applies the Website tab: pages and parameters are one set under one match and one relation. */
export const applyWebsiteDraft = (
  filters: InboxUrlFilters,
  draft: SourceDraft,
): InboxUrlFilters => {
  if (draftValueCount(draft, "website") === 0) {
    return { ...filters, ...NO_WEBSITE_FILTER }
  }
  return {
    ...filters,
    ...toDirect(filters),
    websiteUrls: draft.websiteUrls.length > 0 ? draft.websiteUrls : undefined,
    websiteParams:
      draft.websiteParams.length > 0 ? draft.websiteParams : undefined,
    websiteMatch: draft.websiteMatch,
    websiteRelation: draft.websiteRelation,
  }
}

/**
 * What the Ads and Website "Filter" buttons apply: both tabs, since they never
 * conflict (each one limits the list to direct conversations), so an edit on
 * the other tab is not lost when the popover closes.
 */
export const applyDirectDrafts = (
  filters: InboxUrlFilters,
  draft: SourceDraft,
): InboxUrlFilters => applyWebsiteDraft(applyAdsDraft(filters, draft), draft)

/** Whether applying the Ads and Website tabs would change something: a value is picked or one is applied. */
export const canApplyDirectDrafts = (
  filters: InboxUrlFilters,
  draft: SourceDraft,
): boolean =>
  (["ads", "website"] as const).some(
    (tab) =>
      draftValueCount(draft, tab) > 0 || appliedValueCount(filters, tab) > 0,
  )

/** The part of a draft one tab owns, in a form that compares equal for the same choice. */
const tabKey = (draft: SourceDraft, tab: SourceTab): string => {
  switch (tab) {
    case "posts":
      return JSON.stringify([draft.postMode, [...draft.postIds].sort()])
    case "ads":
      return JSON.stringify([
        draft.adChoice,
        [...draft.adIds].sort(),
        [...draft.adProviders].sort(),
        draft.adMatch,
        draft.adRelation,
      ])
    case "website":
      return JSON.stringify([
        [...draft.websiteUrls].sort(),
        [...draft.websiteParams].sort(),
        draft.websiteMatch,
        draft.websiteRelation,
      ])
    default:
      return ""
  }
}

/**
 * Whether the tab's draft differs from what is applied: what its "Filter"
 * would change. The draft is compared as it would be applied, so a choice that
 * applies as nothing (a switch with no value picked) is not a change.
 */
export const isTabDirty = (
  tab: SourceTab,
  draft: SourceDraft,
  applied: InboxUrlFilters,
): boolean => {
  const appliedByTab = {
    posts: applyPostsDraft(applied, draft, "include"),
    ads: applyAdsDraft(applied, draft),
    website: applyWebsiteDraft(applied, draft),
  }[tab]
  return tabKey(draftOf(appliedByTab), tab) !== tabKey(draftOf(applied), tab)
}

/** Whether the list is showing this kind (applying a source filter of another kind would turn it off): the Kind item, or a filter that implies it (`impliedInboxKinds`, the list's own rule). */
export const isShowingKind = (
  filters: InboxUrlFilters,
  kind: ListKind,
): boolean => filters.kind === kind || impliedInboxKinds(filters).has(kind)
