import { createSerializer } from "nuqs/server"
import { describe, expect, test } from "vitest"
import {
  advancedFiltersOf,
  buildConversationFilters,
  compactAdvancedFilters,
  conversationFilterParsers,
  conversationFiltersKey,
  countAdvancedConditions,
  countAssigneeConditions,
  countOrderConditions,
  countTagConditions,
  filtersReactTo,
  hasInboxUrlFilters,
  hasMembershipFilters,
  type InboxUrlFilters,
  isNarrowedByFilters,
  loadConversationFilterParams,
  needsIntervalRefresh,
  normalizeInboxUrlFilters,
  type RawConversationFilterParams,
  toConversationFilterParams,
  toRequestFilters,
} from "../src/features/conversations/lib/conversation-filter-url"
import {
  addInboxId,
  setHasOrder,
  setUntagged,
  toggleAssignee,
  toggleOrderStatus,
  toggleTag,
} from "../src/features/conversations/lib/filter-by-changes"
import {
  hasProviderAiChannelConflict,
  inboxFilterViolations,
  MAX_FILTER_INBOXES,
  MAX_FILTER_VALUES,
} from "../src/features/conversations/schema/query"

const empty: RawConversationFilterParams = toConversationFilterParams({})

describe("conversation filter URL state", () => {
  test("round-trips every filter through the query parameters", () => {
    const filters = {
      unread: true as const,
      kind: "comment" as const,
      replyState: "unreplied" as const,
      order: "waitingLongest" as const,
      tagIds: ["1", "2"],
      tagMatch: "any" as const,
      excludeTagIds: ["3"],
      assignedIds: ["u_4", "unassigned"],
      hasOrder: true,
      orderStatuses: ["pending" as const],
      excludeOrderStatuses: ["cancelled" as const],
      postIds: ["9"],
    }
    expect(
      normalizeInboxUrlFilters(toConversationFilterParams(filters)),
    ).toMatchObject(filters)
  })

  test("writes nothing for a default or an empty filter", () => {
    const params = toConversationFilterParams(
      normalizeInboxUrlFilters({ ...empty, tagMatch: "all", tagIds: ["1"] }),
    )
    expect(params.tagMatch).toBeNull()
    // The serializer writes no parameter for it, not even the repeated keys of the website filter.
    expect(createSerializer(conversationFilterParsers)(empty)).toBe("")
    expect(hasInboxUrlFilters(normalizeInboxUrlFilters(empty))).toBe(false)
  })

  test("ignores values the list would reject instead of sending them", () => {
    const filters = normalizeInboxUrlFilters({
      ...empty,
      tagIds: ["12", "not-an-id"],
      assignedIds: ["u_5", "x_9"],
      postIds: ["1"],
    })
    expect(filters.tagIds).toBeUndefined()
    expect(filters.assignedIds).toBeUndefined()
    expect(filters.postIds).toEqual(["1"])
  })

  test("a hand-edited combination never breaks a rule of the list", () => {
    const filters = normalizeInboxUrlFilters({
      ...empty,
      kind: "direct",
      postIds: ["1"],
      tagIds: ["1"],
      excludeTagIds: ["1"],
      untagged: true,
      hasOrder: false,
      orderStatuses: ["pending"],
      order: "waitingLongest",
    })
    expect(inboxFilterViolations(toRequestFilters(filters))).toEqual([])
  })

  test("kind=direct next to a post filter keeps the post filter and replaces the kind with comment", () => {
    const filters = normalizeInboxUrlFilters({
      ...empty,
      kind: "direct",
      postIds: ["1"],
    })
    expect(filters.kind).toBe("comment")
    expect(filters.postIds).toEqual(["1"])
  })

  test("tagMatch without included tags is dropped, and duplicates collapse", () => {
    expect(
      normalizeInboxUrlFilters({ ...empty, tagMatch: "any" }).tagMatch,
    ).toBeUndefined()
    expect(
      normalizeInboxUrlFilters({ ...empty, tagIds: ["1", "1", "2"] }).tagIds,
    ).toEqual(["1", "2"])
  })

  test("round-trips the phone, Comments option and AI state filters", () => {
    for (const filters of [
      { hasPhone: true },
      { hasEmail: true },
      { hasPhone: false, hasEmail: false },
      { hasPhone: true, hasEmail: false },
      {
        hasPhone: false,
        kind: "direct" as const,
        aiState: "handedOver" as const,
      },
      { kind: "comment" as const, privateReplyStatus: "notSent" as const },
      { kind: "comment" as const, orderMarked: true as const },
      { kind: "comment" as const, postLiveState: "live" as const },
      { kind: "comment" as const, postLiveState: "notLive" as const },
    ]) {
      expect(
        normalizeInboxUrlFilters(toConversationFilterParams(filters)),
      ).toMatchObject(filters)
    }
  })

  test("reads the new parameters from a query string and drops what is malformed", () => {
    expect(
      loadConversationFilterParams({
        hasPhone: "false",
        hasEmail: "false",
        orderMarked: "true",
        aiState: "turnedOff",
        postLiveState: "maybe",
        privateReplyStatus: "",
      }),
    ).toMatchObject({
      hasPhone: false,
      hasEmail: false,
      orderMarked: true,
      aiState: "turnedOff",
      postLiveState: null,
      privateReplyStatus: null,
    })
  })

  test("a link keeps one Comments option, and only the side the toolbar offers", () => {
    expect(
      normalizeInboxUrlFilters({
        ...empty,
        kind: "comment",
        orderMarked: true,
        postLiveState: "live",
        privateReplyStatus: "notSent",
      }),
    ).toMatchObject({
      privateReplyStatus: "notSent",
      orderMarked: undefined,
      postLiveState: undefined,
    })
    expect(
      normalizeInboxUrlFilters({
        ...empty,
        kind: "comment",
        orderMarked: false,
        privateReplyStatus: "sent",
      }),
    ).toMatchObject({
      privateReplyStatus: undefined,
      orderMarked: undefined,
    })
  })

  test("a Comments option or an AI state fills in the kind it belongs to", () => {
    expect(normalizeInboxUrlFilters({ ...empty, orderMarked: true }).kind).toBe(
      "comment",
    )
    expect(
      normalizeInboxUrlFilters({ ...empty, aiState: "handling" }).kind,
    ).toBe("direct")
    // The kind the list would reject is replaced by the one the filter implies.
    expect(
      normalizeInboxUrlFilters({
        ...empty,
        kind: "direct",
        postLiveState: "live",
      }),
    ).toMatchObject({ kind: "comment", postLiveState: "live" })
    expect(
      normalizeInboxUrlFilters({
        ...empty,
        kind: "comment",
        aiState: "handling",
      }),
    ).toMatchObject({ kind: "direct", aiState: "handling" })
  })

  test("a post filter fills in the comment kind, with the AI state it cannot be combined with dropped", () => {
    expect(
      normalizeInboxUrlFilters({
        ...empty,
        kind: "comment",
        postIds: ["1"],
        aiState: "handling",
      }),
    ).toMatchObject({ kind: "comment", postIds: ["1"], aiState: undefined })
    expect(
      normalizeInboxUrlFilters({
        ...empty,
        excludePostIds: ["2"],
        aiState: "handling",
      }),
    ).toMatchObject({
      kind: "comment",
      excludePostIds: ["2"],
      aiState: undefined,
    })
  })

  test("a link that carries a comment marker the toolbar cannot show still opens the comments", () => {
    for (const marker of [
      { privateReplyStatus: "sent" as const },
      { orderMarked: false },
    ]) {
      expect(normalizeInboxUrlFilters({ ...empty, ...marker })).toEqual({
        kind: "comment",
      })
    }
    // The kind that contradicts them is replaced by the one they belong to.
    expect(
      normalizeInboxUrlFilters({
        ...empty,
        kind: "direct",
        orderMarked: false,
      }),
    ).toEqual({ kind: "comment" })
  })

  test("the comment thread mode alone opens the comment list the API returns for it", () => {
    expect(
      normalizeInboxUrlFilters({ ...empty, postSourceMode: "commentThread" }),
    ).toEqual({ kind: "comment" })
  })

  test("an AI state next to a Comments option keeps the Comments option only", () => {
    expect(
      normalizeInboxUrlFilters({
        ...empty,
        aiState: "handling",
        orderMarked: true,
      }),
    ).toMatchObject({
      kind: "comment",
      orderMarked: true,
      aiState: undefined,
    })
  })

  describe("Reviews", () => {
    test("round-trips the review kind and its recommendation, and writes them as plain parameters", () => {
      const filters = {
        kind: "review" as const,
        recommendation: "negative" as const,
        replyState: "unreplied" as const,
      }
      expect(
        normalizeInboxUrlFilters(toConversationFilterParams(filters)),
      ).toMatchObject(filters)
      expect(toConversationFilterParams(filters)).toMatchObject({
        kind: "review",
        recommendation: "negative",
      })
      expect(toConversationFilterParams({})).toMatchObject({
        recommendation: null,
      })
    })

    test("a recommendation fills in the review kind it belongs to", () => {
      expect(
        normalizeInboxUrlFilters({ ...empty, recommendation: "positive" }),
      ).toMatchObject({ kind: "review", recommendation: "positive" })
    })

    test("the unknown recommendation is an API-only filter: a link that carries it opens as all reviews", () => {
      expect(
        normalizeInboxUrlFilters({ ...empty, recommendation: "unknown" }),
      ).toMatchObject({ kind: "review", recommendation: undefined })
    })

    test.each([
      ["a comment kind", { kind: "comment" as const }],
      ["a direct kind", { kind: "direct" as const }],
    ])("a recommendation next to %s keeps the recommendation, as the review list it asks for", (_name, params) => {
      const filters = normalizeInboxUrlFilters({
        ...empty,
        ...params,
        recommendation: "positive",
      })
      expect(filters).toMatchObject({
        kind: "review",
        recommendation: "positive",
      })
      expect(inboxFilterViolations(toRequestFilters(filters))).toEqual([])
    })

    test("the review kind never opens with a post, bot or source filter the list refuses", () => {
      const filters = normalizeInboxUrlFilters({
        ...empty,
        kind: "review",
        postIds: ["9"],
        aiState: "handling",
        adProviders: ["meta"],
      })
      expect(inboxFilterViolations(toRequestFilters(filters))).toEqual([])
    })

    test("reads the parameters from a query string and drops a malformed recommendation", () => {
      expect(
        normalizeInboxUrlFilters(
          loadConversationFilterParams("?kind=review&recommendation=positive"),
        ),
      ).toMatchObject({ kind: "review", recommendation: "positive" })
      expect(
        normalizeInboxUrlFilters(
          loadConversationFilterParams("?kind=review&recommendation=great"),
        ),
      ).toMatchObject({ kind: "review", recommendation: undefined })
    })

    test("the request carries the recommendation to the list", () => {
      expect(
        toRequestFilters({ kind: "review", recommendation: "positive" }),
      ).toMatchObject({ kind: "review", recommendation: "positive" })
    })
  })

  test("no combination of the new parameters breaks a rule of the list", () => {
    const kinds = [null, "comment", "direct", "review"] as const
    const aiStates = [null, "handling", "turnedOff", "handedOver"] as const
    const options = [
      {},
      { privateReplyStatus: "notSent" },
      { privateReplyStatus: "sent" },
      { orderMarked: true },
      { orderMarked: false },
      { postLiveState: "live" },
      { postLiveState: "notLive", orderMarked: true },
    ] as const
    for (const kind of kinds) {
      for (const aiState of aiStates) {
        for (const option of options) {
          for (const hasPhone of [null, true, false]) {
            for (const hasEmail of [null, true, false]) {
              const filters = normalizeInboxUrlFilters({
                ...empty,
                kind,
                aiState,
                hasPhone,
                hasEmail,
                ...option,
              })
              expect(inboxFilterViolations(toRequestFilters(filters))).toEqual(
                [],
              )
            }
          }
        }
      }
    }
  })

  test("round-trips a date range, with and without an hour window", () => {
    const range = {
      dateField: "updated" as const,
      from: "2026-12-01T00:00:00+07:00",
      to: "2026-12-08T00:00:00+07:00",
    }
    expect(
      normalizeInboxUrlFilters(toConversationFilterParams(range)),
    ).toMatchObject(range)
    const withHours = {
      ...range,
      dateField: "created" as const,
      hourFrom: 9,
      hourTo: 17,
      timezone: "Asia/Ho_Chi_Minh",
    }
    expect(
      normalizeInboxUrlFilters(toConversationFilterParams(withHours)),
    ).toMatchObject(withHours)
  })

  test("reads the date parameters from a query string, the offset's plus sign included", () => {
    expect(
      loadConversationFilterParams({
        dateField: "updated",
        from: "2026-12-01T00:00:00+07:00",
        to: "2026-12-02T00:00:00+07:00",
        hourFrom: "9",
        hourTo: "x",
        timezone: "Asia/Ho_Chi_Minh",
      }),
    ).toMatchObject({
      dateField: "updated",
      from: "2026-12-01T00:00:00+07:00",
      hourFrom: 9,
      hourTo: null,
    })
  })

  test.each([
    [
      "a range without its field",
      { from: "2026-12-01T00:00:00Z", to: "2026-12-02T00:00:00Z" },
    ],
    [
      "a range without its end",
      { dateField: "created", from: "2026-12-01T00:00:00Z" },
    ],
    [
      "a start that is not a date",
      { dateField: "created", from: "yesterday", to: "2026-12-02T00:00:00Z" },
    ],
    [
      "a start without an offset",
      {
        dateField: "created",
        from: "2026-12-01T00:00:00",
        to: "2026-12-02T00:00:00Z",
      },
    ],
    [
      "a start that is not before the end",
      {
        dateField: "created",
        from: "2026-12-02T00:00:00Z",
        to: "2026-12-02T00:00:00Z",
      },
    ],
    [
      "an Updated range over 92 days",
      {
        dateField: "updated",
        from: "2026-01-01T00:00:00Z",
        to: "2026-06-01T00:00:00Z",
      },
    ],
  ] as const)("drops the whole date filter for %s", (_name, date) => {
    const filters = normalizeInboxUrlFilters({
      ...empty,
      ...date,
      unread: true,
    })
    expect(filters).toEqual({ unread: true })
  })

  test.each([
    ["hours without a timezone", { hourFrom: 9, hourTo: 17 }],
    ["a timezone on its own", { timezone: "Asia/Ho_Chi_Minh" }],
    [
      "a timezone the list does not know",
      { hourFrom: 9, hourTo: 17, timezone: "Mars/Olympus" },
    ],
    [
      "an empty window",
      { hourFrom: 17, hourTo: 17, timezone: "Asia/Ho_Chi_Minh" },
    ],
    [
      "hours past the day",
      { hourFrom: 9, hourTo: 25, timezone: "Asia/Ho_Chi_Minh" },
    ],
  ] as const)("drops the hours and keeps the range for %s", (_name, hours) => {
    const range = {
      dateField: "created",
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-02T00:00:00Z",
    } as const
    expect(normalizeInboxUrlFilters({ ...empty, ...range, ...hours })).toEqual(
      range,
    )
  })

  test("hours without a range are dropped", () => {
    expect(
      normalizeInboxUrlFilters({
        ...empty,
        hourFrom: 9,
        hourTo: 17,
        timezone: "Asia/Ho_Chi_Minh",
      }),
    ).toEqual({})
  })

  test("an hour window over a range longer than 92 days drops the range of Updated and only the hours of Created", () => {
    const window = {
      from: "2026-01-01T00:00:00Z",
      to: "2026-06-01T00:00:00Z",
      hourFrom: 9,
      hourTo: 17,
      timezone: "Asia/Ho_Chi_Minh",
    }
    expect(
      normalizeInboxUrlFilters({ ...empty, dateField: "updated", ...window }),
    ).toEqual({})
    expect(
      normalizeInboxUrlFilters({ ...empty, dateField: "created", ...window }),
    ).toEqual({
      dateField: "created",
      from: window.from,
      to: window.to,
    })
  })

  test("a created range of any length is kept without hours", () => {
    const filters = normalizeInboxUrlFilters({
      ...empty,
      dateField: "created",
      from: "2025-01-01T00:00:00Z",
      to: "2026-06-01T00:00:00Z",
    })
    expect(filters.dateField).toBe("created")
  })

  test("the request carries the range as dates, and the same instant is the same request", () => {
    const base = { dateField: "created", hourFrom: undefined } as const
    const request = buildConversationFilters(
      {},
      {
        ...base,
        from: "2026-12-01T00:00:00+07:00",
        to: "2026-12-02T00:00:00+07:00",
      },
    )
    expect(request.from).toEqual(new Date("2026-11-30T17:00:00.000Z"))
    expect(request.to).toEqual(new Date("2026-12-01T17:00:00.000Z"))
    const sameInstant = buildConversationFilters(
      {},
      { ...base, from: "2026-11-30T17:00:00Z", to: "2026-12-01T17:00:00Z" },
    )
    expect(conversationFiltersKey(sameInstant)).toBe(
      conversationFiltersKey(request),
    )
  })

  describe("a provider AI option the chosen channel cannot answer is never sent", () => {
    const withOption = (
      providerAiState: "handling" | "turnedOff" | "handedOver",
    ) => ({ kind: "direct" as const, providerAiState })

    test.each([
      ["a channel without routing", "instagram", "handling"],
      [
        "AI turned off where the reason is not recorded",
        "messenger",
        "turnedOff",
      ],
    ] as const)("%s: the channel is chosen after the option, and the option is dropped", (_label, channel, state) => {
      const request = buildConversationFilters({ channel }, withOption(state))

      expect(request).toMatchObject({ channel, kind: "direct" })
      expect(request.providerAiState).toBeUndefined()
    })

    test("the same pairs are refused by the list itself, so the toolbar and the 422 cannot drift", () => {
      expect(
        hasProviderAiChannelConflict({
          channel: "instagram",
          providerAiState: "handling",
        }),
      ).toBe(true)
      expect(
        hasProviderAiChannelConflict({
          channel: "messenger",
          providerAiState: "turnedOff",
        }),
      ).toBe(true)
    })

    test.each([
      ["whatsapp", "turnedOff"],
      ["whatsapp", "handedOver"],
      ["messenger", "handling"],
      ["messenger", "handedOver"],
      ["omnichannel", "turnedOff"],
    ] as const)("%s with %s is kept", (channel, state) => {
      expect(
        buildConversationFilters({ channel }, withOption(state)),
      ).toMatchObject({ channel, providerAiState: state })
    })

    test("with no channel chosen the option is kept", () => {
      expect(
        buildConversationFilters({}, withOption("turnedOff")),
      ).toMatchObject({ providerAiState: "turnedOff" })
    })
  })

  test("a member without the phone permission opens a link as the plain list", () => {
    const raw = {
      ...empty,
      hasPhone: false,
      hasEmail: false,
      kind: "direct",
    } as const
    expect(
      normalizeInboxUrlFilters(raw, { canFilterByContactInfo: false }),
    ).toMatchObject({
      hasPhone: undefined,
      hasEmail: undefined,
      kind: "direct",
    })
    expect(normalizeInboxUrlFilters(raw).hasPhone).toBe(false)
    expect(normalizeInboxUrlFilters(raw).hasEmail).toBe(false)
  })

  test("a workspace without a store opens a link without its order filters", () => {
    const raw: RawConversationFilterParams = {
      ...empty,
      hasOrder: true,
      orderStatuses: ["pending"],
      excludeOrderStatuses: ["cancelled"],
      tagIds: ["1"],
    }
    expect(normalizeInboxUrlFilters(raw, { hasStore: false })).toMatchObject({
      hasOrder: undefined,
      orderStatuses: undefined,
      excludeOrderStatuses: undefined,
      tagIds: ["1"],
    })
    expect(normalizeInboxUrlFilters(raw).hasOrder).toBe(true)
  })

  test("the request carries Handled by as botCategory, and never next to an AI state", () => {
    expect(
      buildConversationFilters({ keyword: "ann" }, { botCategory: "human" }),
    ).toMatchObject({ botCategory: "human", keyword: "ann" })
    const both = buildConversationFilters(
      {},
      { aiState: "paused", kind: "direct", botCategory: "bot" },
    )
    expect(both).not.toHaveProperty("botCategory")
    expect(both).toMatchObject({ aiState: "paused" })
  })

  test.each([
    "human",
    "bot",
  ] as const)("a link with botCategory=%s keeps it, with no kind implied", (botCategory) => {
    expect(normalizeInboxUrlFilters({ botCategory })).toMatchObject({
      botCategory,
      aiState: undefined,
      kind: undefined,
    })
  })

  test("a link with botCategory=all restricts nothing and is dropped", () => {
    const filters = normalizeInboxUrlFilters({ botCategory: "all" })
    expect(filters.botCategory).toBeUndefined()
    expect(filters.aiState).toBeUndefined()
    expect(filters.kind).toBeUndefined()
  })

  test("an AI state in the link wins over botCategory (the list refuses both)", () => {
    const filters = normalizeInboxUrlFilters({
      botCategory: "human",
      aiState: "turnedOff",
    })
    expect(filters).toMatchObject({ aiState: "turnedOff", kind: "direct" })
    expect(filters.botCategory).toBeUndefined()
  })

  test("botCategory next to another kind is kept: the bot filter applies to every kind", () => {
    expect(
      normalizeInboxUrlFilters({ botCategory: "human", kind: "comment" }),
    ).toMatchObject({ botCategory: "human", kind: "comment" })
  })

  test("a link with aiState=paused keeps it, though the toolbar offers no such option", () => {
    expect(normalizeInboxUrlFilters({ aiState: "paused" })).toMatchObject({
      aiState: "paused",
      kind: "direct",
    })
  })

  test("writing the filters writes botCategory, and clears it when off", () => {
    expect(toConversationFilterParams({ botCategory: "bot" })).toMatchObject({
      botCategory: "bot",
    })
    expect(toConversationFilterParams({ aiState: "paused" })).toMatchObject({
      aiState: "paused",
      botCategory: null,
    })
  })

  test("builds the request from the Advanced values and the URL, Unread as a status", () => {
    const filters = buildConversationFilters(
      { tags: ["followUp"], keyword: "ann" },
      { unread: true, kind: "direct" },
    )
    expect(filters).toMatchObject({
      keyword: "ann",
      kind: "direct",
      tags: ["followUp", "unread"],
    })
    expect(filters).not.toHaveProperty("unread")
  })

  test("an untouched Advanced form is the same request as no form", () => {
    const untouched = compactAdvancedFilters({
      channel: "omnichannel",
      keyword: "",
      tags: [],
      contactFilter: { operator: "and", conditions: [] },
    })
    expect(
      conversationFiltersKey(buildConversationFilters(untouched, {})),
    ).toBe(conversationFiltersKey(buildConversationFilters({}, {})))
  })

  describe("Tasks (resolution)", () => {
    test("Closed and Open round-trip through the URL; All is the default and is never written", () => {
      for (const resolution of ["closed", "open"] as const) {
        const params = toConversationFilterParams({ resolution })
        expect(params.resolution).toBe(resolution)
        expect(normalizeInboxUrlFilters(params).resolution).toBe(resolution)
      }
      expect(toConversationFilterParams({}).resolution).toBeNull()
      expect(
        normalizeInboxUrlFilters({ ...empty, resolution: "all" }).resolution,
      ).toBeUndefined()
      expect(
        hasInboxUrlFilters(
          normalizeInboxUrlFilters({ ...empty, resolution: "all" }),
        ),
      ).toBe(false)
    })

    test("a hand-edited value outside open, closed and all is dropped", () => {
      expect(
        loadConversationFilterParams({ resolution: "done" }).resolution,
      ).toBeNull()
    })

    test("the request carries it, and asks for all (open and completed) when the item is unset", () => {
      expect(
        buildConversationFilters({}, { resolution: "open" }),
      ).toMatchObject({ resolution: "open" })
      expect(buildConversationFilters({}, {})).toMatchObject({
        resolution: "all",
      })
      // The legacy archived status refuses `all`, so it keeps the API default.
      expect(
        buildConversationFilters({ tags: ["archived"] }, {}).resolution,
      ).toBeUndefined()
      expect(
        inboxFilterViolations(
          buildConversationFilters(
            { tags: ["followUp"] },
            { resolution: "all", unread: true },
          ),
        ),
      ).toEqual([])
    })
  })

  test("flags the lists without a realtime signal", () => {
    expect(needsIntervalRefresh({ hasOrder: false })).toBe(true)
    expect(needsIntervalRefresh({ botCategory: "human" })).toBe(true)
    expect(needsIntervalRefresh({ dateField: "updated" })).toBe(false)
    // No event announces a contact's phone or email edited elsewhere: both
    // react to a message and are also refreshed on the interval.
    expect(needsIntervalRefresh({ hasPhone: false })).toBe(true)
    expect(needsIntervalRefresh({ hasEmail: true })).toBe(true)
    // A review edited on the platform publishes no event.
    expect(
      needsIntervalRefresh({ kind: "review", recommendation: "positive" }),
    ).toBe(true)
    expect(hasMembershipFilters({ hasEmail: false })).toBe(true)
    expect(isNarrowedByFilters({ hasEmail: false })).toBe(true)
    expect(hasInboxUrlFilters({ hasEmail: false })).toBe(true)
    expect(
      needsIntervalRefresh({ tagIds: ["1"], replyState: "unreplied" }),
    ).toBe(false)
  })
})

describe("isNarrowedByFilters", () => {
  test("the default list the real builder produces is not narrowed", () => {
    const filters = buildConversationFilters({}, {})

    expect(filters.resolution).toBe("all")
    expect(isNarrowedByFilters(filters)).toBe(false)
  })

  test("the sort order alone does not narrow", () => {
    expect(
      isNarrowedByFilters(
        buildConversationFilters({}, { order: "waitingLongest" }),
      ),
    ).toBe(false)
  })

  test("a Tasks item other than all narrows", () => {
    expect(
      isNarrowedByFilters(buildConversationFilters({}, { resolution: "open" })),
    ).toBe(true)
    expect(
      isNarrowedByFilters(
        buildConversationFilters({}, { resolution: "closed" }),
      ),
    ).toBe(true)
  })

  test("any other filter narrows", () => {
    expect(
      isNarrowedByFilters(buildConversationFilters({}, { tagIds: ["1"] })),
    ).toBe(true)
  })
})

describe("condition counts", () => {
  test("the Tags icon counts included tags, excluded tags and No tags, and nothing else", () => {
    expect(
      countTagConditions({
        tagIds: ["1", "2"],
        tagMatch: "any",
        excludeTagIds: ["3"],
        hasOrder: false,
        assignedIds: ["u_1", "u_2"],
      }),
    ).toBe(3)
    expect(countTagConditions({ untagged: true, excludeTagIds: ["3"] })).toBe(2)
    expect(countTagConditions({ hasOrder: true, assignedIds: ["u_1"] })).toBe(0)
  })

  test("the Assignee and Orders sections count their own conditions", () => {
    const filters = {
      assignedIds: ["u_1", "u_2"],
      hasOrder: true,
      orderStatuses: ["pending" as const],
      excludeOrderStatuses: ["cancelled" as const, "shipped" as const],
      tagIds: ["1"],
    }
    expect(countAssigneeConditions(filters)).toBe(2)
    expect(countOrderConditions(filters)).toBe(4)
    expect(countOrderConditions({ hasOrder: false })).toBe(1)
    expect(countOrderConditions({})).toBe(0)
  })

  test("the funnel's form fields count: a channel, statuses and the contact conditions, and nothing else", () => {
    const advanced = compactAdvancedFilters({
      channel: "messenger",
      tags: ["followUp", "blocked"],
      contactFilter: {
        operator: "and",
        conditions: [
          { field: "email", operator: "isSet" },
          { field: "phone", operator: "isSet" },
        ] as never,
      },
    })
    expect(countAdvancedConditions(advanced)).toBe(1 + 2 + 2)
  })

  test("the funnel's defaults count nothing", () => {
    expect(
      countAdvancedConditions(
        compactAdvancedFilters({
          channel: "omnichannel",
          tags: [],
          contactFilter: { operator: "and", conditions: [] },
        }),
      ),
    ).toBe(0)
  })
})

describe("links written before the toolbar rework still open", () => {
  test.each<[Record<string, string>, Partial<InboxUrlFilters>]>([
    [{ aiState: "handedOver" }, { kind: "direct", aiState: "handedOver" }],
    [{ aiState: "handling" }, { kind: "direct", aiState: "handling" }],
    [
      { providerAiState: "handedOver" },
      { kind: "direct", providerAiState: "handedOver" },
    ],
    [
      { providerAiState: "handling", botCategory: "human" },
      { kind: "direct", providerAiState: "handling", botCategory: "human" },
    ],
    [
      { tagIds: "1,2", tagMatch: "any", untagged: "false" },
      { tagIds: ["1", "2"], tagMatch: "any" },
    ],
    [{ assignedIds: "unassigned,u_1" }, { assignedIds: ["unassigned", "u_1"] }],
    [{ inboxIds: "7,9" }, { inboxIds: ["7", "9"] }],
  ])("%j", (query, expected) => {
    expect(
      normalizeInboxUrlFilters(loadConversationFilterParams(query)),
    ).toMatchObject(expected)
  })

  test("order filters hydrate in a workspace with a store and are dropped without one", () => {
    const params = loadConversationFilterParams({
      hasOrder: "true",
      orderStatuses: ["pending"],
    })
    expect(normalizeInboxUrlFilters(params, { hasStore: true })).toMatchObject({
      hasOrder: true,
      orderStatuses: ["pending"],
    })
    expect(
      normalizeInboxUrlFilters(params, { hasStore: false }).hasOrder,
    ).toBeUndefined()
  })
})

describe("Filter by edits", () => {
  const apply = (
    ...edits: ((filters: Record<string, unknown>) => Record<string, unknown>)[]
  ) => edits.reduce((filters, edit) => edit(filters), {})

  test("no sequence of edits can build a combination the list rejects", () => {
    const edits = [
      (f: object) => toggleTag(f, "include", "1"),
      (f: object) => toggleTag(f, "exclude", "1"),
      (f: object) => toggleTag(f, "include", "2"),
      (f: object) => setUntagged(f, true),
      (f: object) => setHasOrder(f, false),
      (f: object) => toggleOrderStatus(f, "include", "pending"),
      (f: object) => toggleOrderStatus(f, "exclude", "pending"),
      (f: object) => toggleAssignee(f, "u_1"),
    ]
    for (const first of edits) {
      for (const second of edits) {
        for (const third of edits) {
          expect(
            inboxFilterViolations(toRequestFilters(third(second(first({}))))),
          ).toEqual([])
        }
      }
    }
    expect(apply()).toEqual({})
  })

  test("adding an inbox keeps the chosen ones and every other filter", () => {
    expect(addInboxId({ inboxIds: ["9"], tagIds: ["5"] }, "1")).toEqual({
      inboxIds: ["9", "1"],
      tagIds: ["5"],
    })
    expect(addInboxId({}, "1")).toEqual({ inboxIds: ["1"] })
  })

  test("adding an inbox already chosen, or to a full Inbox field, changes nothing", () => {
    const chosen = { inboxIds: ["1"] }
    expect(addInboxId(chosen, "1")).toBe(chosen)

    const full = {
      inboxIds: Array.from(
        { length: MAX_FILTER_INBOXES },
        (_, i) => `${i + 10}`,
      ),
    }
    expect(addInboxId(full, "1")).toBe(full)
    expect(inboxFilterViolations(toRequestFilters(full))).toEqual([])
  })

  test("ticking a tag on one side takes it off the other and ends No tags", () => {
    const included = toggleTag(setUntagged({}, true), "include", "5")
    expect(included.untagged).toBeUndefined()
    expect(toggleTag(included, "exclude", "5")).toMatchObject({
      tagIds: undefined,
      excludeTagIds: ["5"],
    })
  })

  test("No order clears the statuses that must exist", () => {
    const next = setHasOrder(toggleOrderStatus({}, "include", "shipped"), false)
    expect(next.orderStatuses).toBeUndefined()
  })
})

describe("which events can move a conversation in or out of a list", () => {
  const cases: [
    Parameters<typeof filtersReactTo>[0],
    Parameters<typeof filtersReactTo>[1],
    boolean,
  ][] = [
    [{ tags: ["unread"] }, "message", true],
    [{ replyState: "unreplied" }, "message", true],
    [{ assignedIds: ["u_1"] }, "assignment", true],
    [{ assignedIds: ["u_1"] }, "message", false],
    [{ tagIds: ["1"] }, "tag", true],
    [{ untagged: true }, "tag", true],
    [{ tagIds: ["1"] }, "message", false],
    [{ channel: "whatsapp" }, "message", false],
    [{ inboxIds: ["7"] }, "message", false],
    [{ hasOrder: true, postIds: ["9"] }, "tag", false],
    [{ hasPhone: false }, "message", true],
    [{ hasEmail: false }, "message", true],
    [{ hasEmail: true }, "tag", false],
    [{ postLiveState: "notLive" }, "message", true],
    [{ hasPhone: true }, "assignment", false],
    [{ orderMarked: true, privateReplyStatus: "notSent" }, "message", false],
    [{ aiState: "turnedOff" }, "message", false],
    [{ providerAiState: "handling" }, "routing", true],
    [{ providerAiState: "handling" }, "message", false],
    [{ aiState: "turnedOff" }, "routing", false],
    [{ dateField: "created" }, "message", true],
    [{ dateField: "created" }, "assignment", false],
    [{ dateField: "created" }, "tag", false],
    [{ dateField: "updated" }, "message", true],
    [{ dateField: "updated" }, "assignment", true],
    [{ dateField: "updated" }, "tag", true],
    [{ resolution: "closed" }, "message", true],
    [{ resolution: "closed" }, "assignment", false],
    [{ resolution: "all" }, "message", false],
    [{}, "message", false],
  ]

  test.each(cases)("%j reacts to %s: %s", (filters, signal, expected) => {
    expect(filtersReactTo(filters, signal)).toBe(expected)
  })
})

describe("a full list of ticks", () => {
  test("ignores a tick past the limit the list accepts, and still unticks", () => {
    const full = Array.from({ length: MAX_FILTER_VALUES }, (_, i) => String(i))
    const filters = { tagIds: full }
    expect(toggleTag(filters, "include", "extra").tagIds).toEqual(full)
    expect(toggleTag(filters, "include", "0").tagIds).toHaveLength(
      MAX_FILTER_VALUES - 1,
    )
  })
})

describe("advancedFiltersOf", () => {
  const advanced = {
    channel: "messenger",
    status: ["open"],
    keyword: "refund",
    tags: ["archived"],
    contactFilter: {
      operator: "and",
      conditions: [{ field: "firstName", operator: "equals", value: "A" }],
    },
  } as unknown as Parameters<typeof buildConversationFilters>[0]

  test.each([
    ["no url filters", {}],
    ["the Unread toggle", { unread: true }],
  ] as [
    string,
    InboxUrlFilters,
  ][])("rebuilds the same request key with %s", (_name, url) => {
    const built = buildConversationFilters(advanced, url)

    const rebuilt = buildConversationFilters(advancedFiltersOf(built, url), url)

    expect(conversationFiltersKey(rebuilt)).toBe(conversationFiltersKey(built))
  })

  test("takes the Unread toggle back out of tags", () => {
    const url: InboxUrlFilters = { unread: true }
    const built = buildConversationFilters(advanced, url)

    expect(advancedFiltersOf(built, url).tags).toEqual(["archived"])
  })

  test("is empty for a store holding only URL filters", () => {
    expect(
      compactAdvancedFilters(
        advancedFiltersOf(buildConversationFilters({}, {}), {}),
      ),
    ).toEqual(compactAdvancedFilters({}))
  })
})
