import { createSerializer } from "nuqs/server"
import { describe, expect, test } from "vitest"
import {
  conversationFilterParsers,
  fitWebsiteToLink,
  type InboxUrlFilters,
  loadConversationFilterParams,
  MAX_WEBSITE_URL_LENGTH,
  needsIntervalRefresh,
  normalizeInboxUrlFilters,
  type RawConversationFilterParams,
  toConversationFilterParams,
  toRequestFilters,
  websiteLinkLength,
} from "../src/features/conversations/lib/conversation-filter-url"
import {
  appliedValueCount,
  applyAdsDraft,
  applyDirectDrafts,
  applyPostsDraft,
  applyWebsiteDraft,
  canApplyDirectDrafts,
  draftOf,
  draftValueCount,
  initialTab,
  isShowingKind,
  isTabDirty,
  type SourceDraft,
  valueLimit,
  withKind,
} from "../src/features/conversations/lib/source-filters"
import {
  inboxFilterViolations,
  MAX_ALL_MATCH_VALUES,
  MAX_FILTER_VALUES,
} from "../src/features/conversations/schema/query"

const empty: RawConversationFilterParams = toConversationFilterParams({})

/** What a link or the toolbar ends up with: the filters as the URL carries them. */
const throughUrl = (filters: InboxUrlFilters): InboxUrlFilters =>
  normalizeInboxUrlFilters(toConversationFilterParams(filters))

const serializeFilters = createSerializer(conversationFilterParsers)

/** What a shared link does to the filters: written by the real serializer, read by the real server loader. */
const throughRealUrl = (filters: InboxUrlFilters): InboxUrlFilters =>
  normalizeInboxUrlFilters(
    loadConversationFilterParams(
      serializeFilters(toConversationFilterParams(filters)),
    ),
  )

const violations = (filters: InboxUrlFilters) =>
  inboxFilterViolations(toRequestFilters(filters)).map((rule) => rule.message)

const PAGE = "https://shop.example.com/pricing"
const PARAM = "utm_campaign=spring sale"

describe("source filters in the URL", () => {
  test("round-trips ads, website and the private reply mode, writing only what is not a default", () => {
    const filters: InboxUrlFilters = {
      kind: "direct",
      adIds: ["120", "121"],
      adMatch: "all",
      adRelation: "origin",
      websiteUrls: [PAGE],
      websiteParams: [PARAM],
      websiteMatch: "all",
      websiteRelation: "origin",
      postSourceMode: "privateReplyDm",
      postIds: ["9"],
    }
    expect(throughUrl(filters)).toEqual(expect.objectContaining(filters))

    const defaults = toConversationFilterParams({
      adProviders: ["meta"],
      adMatch: "any",
      adRelation: "touch",
      websiteUrls: [PAGE],
      websiteMatch: "any",
      websiteRelation: "touch",
      postSourceMode: "commentThread",
    })
    expect(defaults).toMatchObject({ adProviders: ["meta"] })
    expect(throughUrl({ adProviders: ["meta"], adMatch: "any" })).toMatchObject(
      { adMatch: undefined, adRelation: undefined },
    )
    expect(
      normalizeInboxUrlFilters({
        ...defaults,
        adMatch: "any",
        adRelation: "touch",
        websiteMatch: "any",
        websiteRelation: "touch",
        postSourceMode: "commentThread",
      }),
    ).toMatchObject({
      adMatch: undefined,
      adRelation: undefined,
      websiteMatch: undefined,
      websiteRelation: undefined,
      postSourceMode: undefined,
    })
  })

  test("a page or parameter comes back from a real link exactly as it was written, whatever characters it holds", () => {
    const values = {
      websiteUrls: [
        "https://shop.example.com/a%2Cb",
        "https://shop.example.com/a,b",
        "https://shop.example.com/50%25",
      ],
      websiteParams: ["utm_campaign=a%2Cb", "utm_campaign=a,b"],
    }
    const filters: InboxUrlFilters = { kind: "direct", ...values }
    const url = serializeFilters(toConversationFilterParams(filters))

    // One key per value, so no character of a value is read as a separator.
    expect(new URLSearchParams(url).getAll("websiteUrls")).toEqual(
      values.websiteUrls,
    )
    expect(throughRealUrl(filters)).toMatchObject(values)
    expect(violations(throughRealUrl(filters))).toEqual([])
  })

  test("a hand-edited website value never throws and drops only itself", () => {
    expect(
      throughRealUrl({
        websiteUrls: ["not a url"],
        websiteParams: [""],
        tagIds: ["7"],
      }),
    ).toMatchObject({
      websiteUrls: undefined,
      websiteParams: undefined,
      tagIds: ["7"],
    })
    expect(() =>
      loadConversationFilterParams("?websiteUrls=%E0%A4%A&websiteParams="),
    ).not.toThrow()
  })

  test("a link keeps as many pages as fit, dropping the rest from the end", () => {
    const page = (index: number) =>
      `https://shop.example.com/${index}${"x".repeat(300)}`
    const filters: InboxUrlFilters = {
      kind: "direct",
      websiteUrls: Array.from({ length: 30 }, (_, index) => page(index)),
      websiteParams: [PARAM],
    }
    // Thirty pages of about 330 characters would not fit.
    expect(
      websiteLinkLength(filters.websiteUrls ?? [], filters.websiteParams ?? []),
    ).toBeGreaterThan(MAX_WEBSITE_URL_LENGTH)

    const fitted = throughRealUrl(filters)
    expect(fitted.websiteUrls?.length).toBeGreaterThan(0)
    expect(fitted.websiteUrls).toEqual(
      filters.websiteUrls?.slice(0, fitted.websiteUrls?.length),
    )
    expect(
      websiteLinkLength(fitted.websiteUrls ?? [], fitted.websiteParams ?? []),
    ).toBeLessThanOrEqual(MAX_WEBSITE_URL_LENGTH)
    // One more page would not have fit: the cut is the longest start that does.
    expect(
      websiteLinkLength(
        filters.websiteUrls?.slice(0, (fitted.websiteUrls?.length ?? 0) + 1) ??
          [],
        [],
      ),
    ).toBeGreaterThan(MAX_WEBSITE_URL_LENGTH)
    expect(fitted.websiteParams).toBeUndefined()
  })

  test("a selection that fits is left as it is", () => {
    const urls = [PAGE, "https://shop.example.com/home"]
    expect(
      fitWebsiteToLink({ websiteUrls: urls, websiteParams: [PARAM] }),
    ).toEqual({
      websiteUrls: urls,
      websiteParams: [PARAM],
    })
  })

  test("a malformed value drops its whole field, never the rest of the link", () => {
    const filters = normalizeInboxUrlFilters({
      ...empty,
      adIds: ["12", "not-an-id"],
      adProviders: null,
      websiteUrls: ["ftp://shop.example.com/a"],
      websiteParams: ["utm_unknown=1"],
      tagIds: ["7"],
    })
    expect(filters.adIds).toBeUndefined()
    expect(filters.websiteUrls).toBeUndefined()
    expect(filters.websiteParams).toBeUndefined()
    expect(filters.tagIds).toEqual(["7"])
    expect(
      normalizeInboxUrlFilters({ ...empty, adProviders: ["bing"] as never })
        .adProviders,
    ).toBeUndefined()
  })

  test("pages are read in the form the recorder stores them, and duplicates collapse", () => {
    const filters = normalizeInboxUrlFilters({
      ...empty,
      websiteUrls: ["HTTPS://Shop.Example.com:443/pricing?x=1#top", PAGE],
    })
    expect(filters.websiteUrls).toEqual([PAGE])
  })

  test.each([
    [
      "a kind that contradicts a source filter gives way to it",
      { kind: "comment", adIds: ["5"] },
      { kind: "direct", adIds: ["5"] },
    ],
    [
      "a source filter does not survive next to a comment-thread post filter",
      { kind: "comment", postIds: ["1"], adIds: ["5"], websiteUrls: [PAGE] },
      {
        kind: "comment",
        postIds: ["1"],
        adIds: undefined,
        websiteUrls: undefined,
      },
    ],
    [
      "a source filter does not survive next to a Comments option",
      { orderMarked: true, websiteParams: [PARAM] },
      { kind: "comment", orderMarked: true, websiteParams: undefined },
    ],
    [
      "messages from comments are chats, so posts do not make the link a comment list",
      { postSourceMode: "privateReplyDm", postIds: ["3"] },
      { kind: "direct", postSourceMode: "privateReplyDm", postIds: ["3"] },
    ],
    [
      "messages from comments need posts",
      { postSourceMode: "privateReplyDm" },
      { postSourceMode: undefined, kind: undefined },
    ],
    [
      "messages from comments cannot exclude posts",
      {
        postSourceMode: "privateReplyDm",
        postIds: ["3"],
        excludePostIds: ["4"],
      },
      { postSourceMode: undefined, postIds: ["3"], kind: "comment" },
    ],
    [
      "an ad and a platform are never both",
      { adIds: ["5"], adProviders: ["meta"] },
      { adIds: ["5"], adProviders: undefined, kind: "direct" },
    ],
    [
      "a match or a relation without values is dropped",
      { adMatch: "all", adRelation: "origin", websiteMatch: "all" },
      {
        adMatch: undefined,
        adRelation: undefined,
        websiteMatch: undefined,
      },
    ],
    [
      "an AI state keeps company with the chat sources",
      { aiState: "handling", websiteUrls: [PAGE] },
      { kind: "direct", aiState: "handling", websiteUrls: [PAGE] },
    ],
  ] as const)("%s", (_name, link, expected) => {
    const filters = normalizeInboxUrlFilters({
      ...empty,
      ...(link as Partial<RawConversationFilterParams>),
    })
    expect(filters).toMatchObject(expected)
    expect(violations(filters)).toEqual([])
  })

  test("'A and B' over the limit loses the match, not the values", () => {
    const ids = Array.from({ length: MAX_ALL_MATCH_VALUES + 1 }, (_, i) =>
      String(i + 1),
    )
    const filters = normalizeInboxUrlFilters({
      ...empty,
      adIds: ids,
      adMatch: "all",
      websiteUrls: ids.map((id) => `https://a.example.com/${id}`),
      websiteMatch: "all",
    })
    expect(filters.adIds).toEqual(ids)
    expect(filters.adMatch).toBeUndefined()
    expect(filters.websiteUrls).toHaveLength(ids.length)
    expect(filters.websiteMatch).toBeUndefined()
  })

  test("over 50 values drops the field, as the list would refuse it", () => {
    const ids = Array.from({ length: MAX_FILTER_VALUES + 1 }, (_, i) =>
      String(i + 1),
    )
    expect(
      normalizeInboxUrlFilters({ ...empty, adIds: ids }).adIds,
    ).toBeUndefined()
  })

  test("no combination of the source parameters breaks a rule of the list", () => {
    const kinds = [null, "comment", "direct"] as const
    const modes = [null, "commentThread", "privateReplyDm"] as const
    const posts = [
      {},
      { postIds: ["1"] },
      { excludePostIds: ["2"] },
      { postIds: ["1"], excludePostIds: ["1"] },
    ] as const
    const sources = [
      {},
      { adIds: ["5"] },
      { adProviders: ["meta", "google"], adMatch: "all", adRelation: "origin" },
      { adIds: ["5"], adProviders: ["google"] },
      { websiteUrls: [PAGE], websiteMatch: "all" },
      { websiteParams: [PARAM], websiteRelation: "origin" },
      { adMatch: "all", websiteMatch: "any" },
    ] as const
    const others = [
      {},
      { orderMarked: true },
      { privateReplyStatus: "notSent" },
      { aiState: "handedOver" },
      { aiState: "handling" },
    ] as const
    for (const kind of kinds) {
      for (const postSourceMode of modes) {
        for (const post of posts) {
          for (const source of sources) {
            for (const other of others) {
              const raw = {
                ...empty,
                kind,
                postSourceMode,
                ...post,
                ...source,
                ...other,
              } as RawConversationFilterParams
              const filters = normalizeInboxUrlFilters(raw)
              expect(violations(filters)).toEqual([])
              // Reading what the URL would then carry changes nothing.
              expect(throughUrl(filters)).toEqual(filters)
            }
          }
        }
      }
    }
  })

  test("the lists with no realtime event for a source are refreshed on the interval", () => {
    expect(needsIntervalRefresh({ adIds: ["5"] })).toBe(true)
    expect(needsIntervalRefresh({ adProviders: ["meta"] })).toBe(true)
    expect(needsIntervalRefresh({ websiteUrls: [PAGE] })).toBe(true)
    expect(needsIntervalRefresh({ websiteParams: [PARAM] })).toBe(true)
    expect(
      needsIntervalRefresh({ adMatch: "all", websiteRelation: "origin" }),
    ).toBe(false)
  })
})

const baseDraft = draftOf({})

describe("the Source popover's draft", () => {
  test("starts from the applied filters and gives them back when applied unchanged", () => {
    const applied: InboxUrlFilters = {
      kind: "direct",
      adProviders: ["meta"],
      adMatch: "all",
      adRelation: "origin",
      websiteUrls: [PAGE],
      websiteParams: [PARAM],
      websiteRelation: "origin",
    }
    const draft = draftOf(applied)
    expect(draft).toMatchObject({
      adChoice: "adProviders",
      adMatch: "all",
      adRelation: "origin",
      websiteMatch: "any",
      websiteRelation: "origin",
    })
    expect(throughUrl(applyAdsDraft(applied, draft))).toEqual(applied)
    expect(throughUrl(applyWebsiteDraft(applied, draft))).toEqual(applied)
  })

  test("opens on the tab that carries an applied filter, and counts each tab's values", () => {
    expect(initialTab({})).toBe("posts")
    expect(initialTab({ websiteUrls: [PAGE] })).toBe("website")
    expect(initialTab({ adIds: ["1"], websiteUrls: [PAGE] })).toBe("ads")
    expect(initialTab({ excludePostIds: ["1"], adIds: ["1"] })).toBe("posts")
    expect(
      appliedValueCount(
        { websiteUrls: [PAGE], websiteParams: [PARAM, "ref=x"] },
        "website",
      ),
    ).toBe(3)
    expect(appliedValueCount({ excludePostIds: ["1", "2"] }, "posts")).toBe(2)
  })

  test("counts the chosen kind of ad only, and 'A and B' allows far fewer values", () => {
    const draft: SourceDraft = {
      ...baseDraft,
      adChoice: "adProviders",
      adIds: ["1", "2", "3"],
      adProviders: ["meta"],
    }
    expect(draftValueCount(draft, "ads")).toBe(1)
    expect(valueLimit("all")).toBeLessThan(valueLimit("any"))
    expect(valueLimit("any")).toBe(MAX_FILTER_VALUES)
  })

  test("applying the Ads tab applies the chosen kind only and clears an empty one", () => {
    const draft: SourceDraft = {
      ...baseDraft,
      adChoice: "adProviders",
      adIds: ["1"],
      adProviders: ["google"],
    }
    expect(applyAdsDraft({}, draft)).toMatchObject({
      kind: "direct",
      adIds: undefined,
      adProviders: ["google"],
    })
    expect(
      applyAdsDraft(
        { kind: "direct", adIds: ["1"], adMatch: "all" },
        { ...draft, adProviders: [] },
      ),
    ).toMatchObject({ adIds: undefined, adProviders: undefined })
  })

  test("pages and parameters are applied as one set under one match and relation", () => {
    const applied = applyWebsiteDraft(
      {},
      {
        ...baseDraft,
        websiteUrls: [PAGE],
        websiteParams: [],
        websiteMatch: "all",
        websiteRelation: "origin",
      },
    )
    expect(applied).toMatchObject({
      kind: "direct",
      websiteUrls: [PAGE],
      websiteParams: undefined,
      websiteMatch: "all",
      websiteRelation: "origin",
    })
  })

  test("a review list is told apart from comments and chats, so the source notes can name it", () => {
    const reviews: InboxUrlFilters = {
      kind: "review",
      recommendation: "positive",
    }
    expect(isShowingKind(reviews, "review")).toBe(true)
    expect(isShowingKind({ recommendation: "negative" }, "review")).toBe(true)
    expect(isShowingKind({ kind: "comment" }, "review")).toBe(false)
    expect(isShowingKind({ kind: "direct", adIds: ["5"] }, "review")).toBe(
      false,
    )
    expect(isShowingKind(reviews, "comment")).toBe(false)
    expect(isShowingKind(reviews, "direct")).toBe(false)
    expect(
      applyAdsDraft(reviews, { ...baseDraft, adIds: ["8"] }),
    ).toMatchObject({ kind: "direct", recommendation: undefined })
  })

  test("comment threads and chats never stay together: each apply turns off what the other kind cannot hold", () => {
    const comments: InboxUrlFilters = {
      kind: "comment",
      privateReplyStatus: "notSent",
      postIds: ["1"],
    }
    const chats: InboxUrlFilters = {
      kind: "direct",
      aiState: "handling",
      adIds: ["5"],
      websiteUrls: [PAGE],
    }
    expect(isShowingKind(comments, "comment")).toBe(true)
    expect(isShowingKind(comments, "direct")).toBe(false)
    expect(isShowingKind(chats, "comment")).toBe(false)
    expect(isShowingKind(chats, "direct")).toBe(true)

    expect(
      applyAdsDraft(comments, { ...baseDraft, adIds: ["8"] }),
    ).toMatchObject({
      kind: "direct",
      privateReplyStatus: undefined,
      postIds: undefined,
      adIds: ["8"],
    })
    expect(
      applyPostsDraft(chats, { ...baseDraft, postIds: ["2"] }, "exclude"),
    ).toMatchObject({
      kind: "comment",
      excludePostIds: ["2"],
      postIds: undefined,
      aiState: undefined,
      adIds: undefined,
      websiteUrls: undefined,
    })
  })

  test("the Ads and Website tabs apply together: an edit on the other tab is kept", () => {
    const draft: SourceDraft = {
      ...baseDraft,
      adIds: ["5"],
      adMatch: "all",
      websiteParams: [PARAM],
      websiteRelation: "origin",
    }
    expect(
      applyDirectDrafts({ kind: "comment", orderMarked: true }, draft),
    ).toEqual(
      expect.objectContaining({
        kind: "direct",
        orderMarked: undefined,
        adIds: ["5"],
        adMatch: "all",
        websiteParams: [PARAM],
        websiteRelation: "origin",
      }),
    )
    // Clearing one tab clears only that tab.
    expect(
      applyDirectDrafts(
        { kind: "direct", adIds: ["5"], websiteUrls: [PAGE] },
        { ...baseDraft, adIds: [], websiteUrls: [PAGE] },
      ),
    ).toMatchObject({ adIds: undefined, websiteUrls: [PAGE] })
  })

  test("the Ads and Website apply is on when either tab holds a value or an applied filter", () => {
    expect(canApplyDirectDrafts({}, baseDraft)).toBe(false)
    expect(
      canApplyDirectDrafts({}, { ...baseDraft, websiteUrls: [PAGE] }),
    ).toBe(true)
    expect(
      canApplyDirectDrafts({ kind: "direct", adIds: ["5"] }, baseDraft),
    ).toBe(true)
    // Posts are not part of it.
    expect(canApplyDirectDrafts({ postIds: ["1"] }, baseDraft)).toBe(false)
  })

  test("a tab is dirty while its draft differs from what is applied, and a draft that applies as nothing is not", () => {
    const applied: InboxUrlFilters = {
      kind: "direct",
      adIds: ["5", "6"],
      websiteUrls: [PAGE],
    }
    const same = draftOf(applied)
    expect(isTabDirty("ads", same, applied)).toBe(false)
    expect(isTabDirty("website", same, applied)).toBe(false)
    expect(isTabDirty("posts", same, applied)).toBe(false)

    // The same values in another order are the same choice.
    expect(isTabDirty("ads", { ...same, adIds: ["6", "5"] }, applied)).toBe(
      false,
    )
    expect(isTabDirty("ads", { ...same, adIds: ["5"] }, applied)).toBe(true)
    expect(isTabDirty("ads", { ...same, adMatch: "all" }, applied)).toBe(true)
    expect(
      isTabDirty("website", { ...same, websiteRelation: "origin" }, applied),
    ).toBe(true)
    // Only the tab that was edited is dirty.
    expect(isTabDirty("posts", { ...same, adIds: [] }, applied)).toBe(false)

    // A switch with nothing picked on a tab with nothing applied applies as nothing.
    expect(
      isTabDirty("ads", { ...baseDraft, adChoice: "adProviders" }, {}),
    ).toBe(false)
    expect(isTabDirty("ads", { ...baseDraft, adIds: ["5"] }, {})).toBe(true)
    expect(
      isTabDirty("posts", { ...baseDraft, postMode: "privateReplyDm" }, {}),
    ).toBe(false)
    expect(isTabDirty("posts", { ...baseDraft, postIds: ["1"] }, {})).toBe(true)
  })

  test("the Messages item counts as a filter that Comments mode turns off", () => {
    expect(isShowingKind({ kind: "direct" }, "direct")).toBe(true)
    expect(isShowingKind({ kind: "comment" }, "direct")).toBe(false)
    expect(isShowingKind({}, "direct")).toBe(false)
    // What it says is true: applying comment-thread posts does turn it off.
    expect(
      applyPostsDraft(
        { kind: "direct" },
        { ...baseDraft, postIds: ["2"] },
        "include",
      ),
    ).toMatchObject({ kind: "comment", postIds: ["2"] })
  })

  test("messages from comments keep the chat filters and drop the comment ones", () => {
    const applied = applyPostsDraft(
      { kind: "comment", orderMarked: true, excludePostIds: ["1"] },
      { ...baseDraft, postMode: "privateReplyDm", postIds: ["7"] },
      "exclude",
    )
    expect(applied).toEqual(
      expect.objectContaining({
        kind: "direct",
        postSourceMode: "privateReplyDm",
        postIds: ["7"],
        orderMarked: undefined,
        excludePostIds: undefined,
      }),
    )
    expect(
      applyAdsDraft(applied, { ...baseDraft, adIds: ["5"] }),
    ).toMatchObject({ postSourceMode: "privateReplyDm", postIds: ["7"] })
  })

  test("no posts clears the post filter of either mode and leaves the rest", () => {
    expect(
      applyPostsDraft(
        {
          kind: "direct",
          postSourceMode: "privateReplyDm",
          postIds: ["7"],
          adIds: ["5"],
        },
        { ...baseDraft, postMode: "privateReplyDm", postIds: [] },
        "include",
      ),
    ).toMatchObject({
      postIds: undefined,
      postSourceMode: undefined,
      adIds: ["5"],
    })
  })

  test("the Comments and Messages items take their own filters and leave the other's", () => {
    const filters: InboxUrlFilters = {
      kind: "direct",
      adIds: ["5"],
      postSourceMode: "privateReplyDm",
      postIds: ["7"],
      aiState: "handling",
    }
    expect(withKind(filters, "direct")).toMatchObject({
      adIds: ["5"],
      postSourceMode: "privateReplyDm",
      postIds: ["7"],
      aiState: undefined,
    })
    expect(withKind(filters, "comment")).toMatchObject({
      kind: "comment",
      adIds: undefined,
      postSourceMode: undefined,
      postIds: undefined,
    })
    expect(
      withKind(
        { kind: "comment", postIds: ["1"], excludePostIds: ["2"] },
        "comment",
      ),
    ).toMatchObject({ postIds: ["1"], excludePostIds: ["2"] })
    expect(
      withKind(
        { kind: "direct", postIds: ["1"], websiteUrls: [PAGE] },
        undefined,
      ),
    ).toMatchObject({
      kind: undefined,
      postIds: undefined,
      websiteUrls: undefined,
    })
    expect(
      withKind({ kind: "comment", postIds: ["1"] }, "direct"),
    ).toMatchObject({ postIds: undefined, excludePostIds: undefined })
  })

  test("the Reviews item keeps its recommendation and leaves no comment-only or direct-only filter, and the other kinds drop the recommendation", () => {
    const filters: InboxUrlFilters = {
      kind: "direct",
      aiState: "handling",
      adIds: ["5"],
      postSourceMode: "privateReplyDm",
      postIds: ["7"],
      recommendation: "positive",
    }
    expect(withKind(filters, "review")).toMatchObject({
      kind: "review",
      recommendation: "positive",
      aiState: undefined,
      adIds: undefined,
      postSourceMode: undefined,
      postIds: undefined,
      excludePostIds: undefined,
    })
    for (const kind of ["comment", "direct", undefined] as const) {
      expect(
        withKind({ kind: "review", recommendation: "negative" }, kind),
      ).toMatchObject({ kind, recommendation: undefined })
    }
    // A post or a source picked in the Source popover turns the review list off.
    expect(
      applyPostsDraft(
        { kind: "review", recommendation: "positive" },
        { ...baseDraft, postIds: ["9"] },
        "include",
      ),
    ).toMatchObject({ kind: "comment", recommendation: undefined })
    expect(
      applyAdsDraft(
        { kind: "review", recommendation: "positive" },
        { ...baseDraft, adIds: ["5"] },
      ),
    ).toMatchObject({ kind: "direct", recommendation: undefined })
  })

  test("no state the popover and the toolbar can reach asks the list for something it refuses", () => {
    const starts: InboxUrlFilters[] = [
      {},
      { kind: "comment" },
      { kind: "comment", orderMarked: true, postIds: ["1"] },
      { kind: "comment", excludePostIds: ["2"], postLiveState: "live" },
      { kind: "direct", aiState: "turnedOff" },
      { kind: "direct", adIds: ["5"], adMatch: "all" },
      { kind: "direct", postSourceMode: "privateReplyDm", postIds: ["3"] },
      { kind: "direct", websiteUrls: [PAGE], websiteParams: [PARAM] },
      { kind: "review", recommendation: "negative", replyState: "unreplied" },
      { resolution: "closed", tagIds: ["1"], hasPhone: true },
    ]
    const postDrafts: SourceDraft[] = [
      { ...baseDraft, postIds: [] },
      { ...baseDraft, postIds: ["9"] },
      { ...baseDraft, postMode: "privateReplyDm", postIds: ["9", "10"] },
    ]
    const adDrafts: SourceDraft[] = [
      { ...baseDraft, adIds: [] },
      { ...baseDraft, adIds: ["5", "6"], adMatch: "all", adRelation: "origin" },
      {
        ...baseDraft,
        adChoice: "adProviders",
        adProviders: ["meta", "google"],
      },
      { ...baseDraft, adChoice: "adProviders", adProviders: [] },
    ]
    const websiteDrafts: SourceDraft[] = [
      { ...baseDraft },
      { ...baseDraft, websiteUrls: [PAGE], websiteMatch: "all" },
      { ...baseDraft, websiteParams: [PARAM], websiteRelation: "origin" },
      { ...baseDraft, websiteUrls: [PAGE], websiteParams: [PARAM, "ref=x"] },
    ]
    const reached: InboxUrlFilters[] = []
    for (const start of starts) {
      for (const draft of postDrafts) {
        for (const side of ["include", "exclude"] as const) {
          reached.push(applyPostsDraft(start, draft, side))
        }
      }
      for (const draft of adDrafts) {
        reached.push(applyAdsDraft(start, draft))
      }
      for (const draft of websiteDrafts) {
        reached.push(applyWebsiteDraft(start, draft))
      }
      for (const ads of adDrafts) {
        for (const website of websiteDrafts) {
          reached.push(
            applyDirectDrafts(start, {
              ...ads,
              websiteUrls: website.websiteUrls,
              websiteParams: website.websiteParams,
              websiteMatch: website.websiteMatch,
              websiteRelation: website.websiteRelation,
            }),
          )
        }
      }
      for (const kind of ["comment", "direct", "review", undefined] as const) {
        reached.push(withKind(start, kind))
      }
    }
    for (const filters of reached) {
      expect(violations(filters)).toEqual([])
      // The URL keeps what the popover applied: reading it twice changes nothing more.
      expect(throughUrl(throughUrl(filters))).toEqual(throughUrl(filters))
      expect(violations(throughUrl(filters))).toEqual([])
    }
  })

  test("what is applied is what the URL gives back", () => {
    const ads = throughUrl(
      applyAdsDraft(
        { kind: "comment", orderMarked: true },
        { ...baseDraft, adIds: ["5"], adRelation: "origin" },
      ),
    )
    expect(ads).toMatchObject({
      kind: "direct",
      adIds: ["5"],
      adRelation: "origin",
      orderMarked: undefined,
    })
    const viaPosts = throughUrl(
      applyPostsDraft(
        {},
        { ...baseDraft, postMode: "privateReplyDm", postIds: ["4"] },
        "include",
      ),
    )
    expect(viaPosts).toMatchObject({
      kind: "direct",
      postSourceMode: "privateReplyDm",
      postIds: ["4"],
    })
  })
})
