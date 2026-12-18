// @vitest-environment node

import { describe, expect, test, vi } from "vitest"
import type { ZodType } from "zod"

/**
 * Type, empty, count and numeric boundaries of every `conversations.list`
 * parameter, and every documented cross-field conflict, on the three request
 * schemas that share the filter shape: the public GET query, the private list
 * body and the private membership recheck body. A rejected request names the
 * documented field.
 */

const listRoute = vi.hoisted(() => ({}) as { input?: unknown })

vi.mock("@/orpc", () => ({
  workspaceTokenAuthAPIForScope: () => ({
    route: (config: { path: string }) => {
      const chain = {
        input: (schema: unknown) => {
          if (config.path === "/v1/conversations") {
            listRoute.input = schema
          }
          return chain
        },
        output: () => chain,
        errors: () => chain,
        handler: (fn: unknown) => ({ handler: fn }),
      }
      return chain
    },
  }),
}))
vi.mock("@chatbotx.io/business", () => ({
  conversationMemberScope: {},
  conversationService: {},
  ThreadControlUnsupportedError: class extends Error {},
}))
vi.mock("@chatbotx.io/channel-registry/thread-control", () => ({
  requestConversationThreadControl: vi.fn(),
  syncConversationThreadOwner: vi.fn(),
}))
vi.mock("@chatbotx.io/channel-registry/coexist/contact-resync", () => ({
  resyncConversationMessages: vi.fn(),
}))
vi.mock(
  "../src/features/conversations/queries/list-conversations.query",
  () => ({ findConversation: vi.fn(), listConversations: vi.fn() }),
)
vi.mock("@/lib/workspace-quota", () => ({ assertWorkspaceNotBlocked: vi.fn() }))

await import("@/features/conversations/api/public")
const {
  listConversationsRequest,
  recheckConversationMembershipRequest,
  MAX_ALL_MATCH_VALUES,
  MAX_FILTER_INBOXES,
  MAX_FILTER_POSTS,
  MAX_FILTER_VALUES,
} = await import("@/features/conversations/schema/query")
const {
  channelTypes,
  inboxAiStates,
  inboxDateFields,
  inboxListKinds,
  inboxListOrders,
  inboxPostSourceModes,
  inboxPrivateReplyStatuses,
  inboxProviderAiStates,
  inboxReplyStates,
  inboxResolutions,
  inboxSourceRelations,
  inboxTagMatches,
  contactActivityMatches,
  conversationBotCategories,
  conversationSourcePostLiveStates,
  reviewRecommendationFilters,
} = await import("@chatbotx.io/database/partials")

type Query = Record<string, unknown>
type Outcome = { success: boolean; paths: string[] }

const outcome = (result: {
  success: boolean
  error?: { issues: { path: PropertyKey[] }[] }
}): Outcome => ({
  success: result.success,
  paths: (result.error?.issues ?? []).map((issue) => String(issue.path[0])),
})

const publicInput = listRoute.input as ZodType
const SURFACES: { name: string; parse: (query: Query) => Outcome }[] = [
  {
    name: "public GET /v1/conversations",
    parse: (query) => outcome(publicInput.safeParse(query)),
  },
  {
    name: "private conversations list",
    parse: (query) =>
      outcome(
        listConversationsRequest.safeParse({ workspaceId: "1", ...query }),
      ),
  },
  {
    name: "private membership recheck",
    parse: (query) =>
      outcome(
        recheckConversationMembershipRequest.safeParse({
          workspaceId: "1",
          conversationIds: ["1"],
          ...query,
        }),
      ),
  },
]
const publicOnly = SURFACES[0] as (typeof SURFACES)[number]

const ids = (count: number, make: (n: number) => string = String) =>
  Array.from({ length: count }, (_, index) => make(index + 1))
const digits = (count: number) => "1".repeat(count)
const webPage = (n: number) => `https://a.test/p${n}`
const webParam = (n: number) => `utm_source=v${n}`

const FROM = "2026-03-01T00:00:00Z"
const TO_ONE_DAY = "2026-03-02T00:00:00Z"
const range = { dateField: "updated", from: FROM, to: TO_ONE_DAY }
const DAY_MS = 24 * 60 * 60 * 1000
const toAfterDays = (days: number, extraMs = 0) =>
  new Date(Date.parse(FROM) + days * DAY_MS + extraMs).toISOString()

describe.each(SURFACES)("$name: boundaries", ({ name, parse }) => {
  // The membership body carries filters only: no cursor paging.
  const paged = !name.includes("membership")
  const accepts = (query: Query) => {
    expect(parse(query)).toEqual({ success: true, paths: [] })
  }
  const rejects = (query: Query, path: string) => {
    const result = parse(query)
    expect(result.success).toBe(false)
    expect(result.paths).toContain(path)
  }

  describe("resource ids (digits only, at most 18)", () => {
    const FIELDS = [
      "inboxIds",
      "tagIds",
      "excludeTagIds",
      "postIds",
      "excludePostIds",
    ]

    test.each(
      FIELDS.flatMap((field) =>
        [
          ["1", "a plain id"],
          ["0", "zero (accepted here, resolved per workspace later)"],
          ["007", "leading zeros"],
          [digits(18), "18 digits"],
        ].map(([value, label]) => [field, value, label]),
      ),
    )("%s accepts %s (%s)", (field, value) => {
      accepts({ [field as string]: [value] })
    })

    test.each(
      FIELDS.flatMap((field) =>
        [
          [digits(19), "19 digits"],
          [digits(20), "20 digits"],
          ["-1", "negative"],
          ["1.5", "decimal"],
          [" 1", "leading whitespace"],
          ["1 ", "trailing whitespace"],
          ["", "an empty member"],
          ["abc", "letters"],
          [1, "a number"],
          [null, "null member"],
          [{}, "an object member"],
        ].map(([value, label]) => [field, value, label]),
      ),
    )("%s rejects %j (%s)", (field, value) => {
      rejects({ [field as string]: [value] }, field as string)
    })

    test("a valid id next to an invalid one rejects the whole request", () => {
      rejects({ tagIds: ["1", "abc"] }, "tagIds")
    })

    test.each([
      ["inboxIds", MAX_FILTER_INBOXES],
      ["tagIds", MAX_FILTER_VALUES],
      ["excludeTagIds", MAX_FILTER_VALUES],
      ["postIds", MAX_FILTER_POSTS],
      ["excludePostIds", MAX_FILTER_POSTS],
    ] as const)("%s allows %i distinct values and rejects one more", (field, max) => {
      accepts({ [field]: ids(max) })
      rejects({ [field]: ids(max + 1) }, field)
    })

    test.each([
      ["inboxIds", MAX_FILTER_INBOXES],
      ["tagIds", MAX_FILTER_VALUES],
      ["excludeTagIds", MAX_FILTER_VALUES],
      ["postIds", MAX_FILTER_POSTS],
      ["excludePostIds", MAX_FILTER_POSTS],
    ] as const)("%s counts distinct values: max + 1 inputs with a duplicate pass", (field, max) => {
      accepts({ [field]: [...ids(max), "1"] })
    })
  })

  describe("assignedIds", () => {
    test.each([
      "unassigned",
      "u_1",
      "t_1",
      "u_0",
      `u_${digits(18)}`,
      `t_${digits(18)}`,
    ])("accepts %s", (value) => {
      accepts({ assignedIds: [value] })
    })

    test.each([
      `u_${digits(19)}`,
      `t_${digits(19)}`,
      "u_",
      "t_",
      "u_-1",
      "u_1.5",
      "U_1",
      "Unassigned",
      "unassigned ",
      "7",
      "",
      "x_1",
    ])("rejects %j", (value) => {
      rejects({ assignedIds: [value] }, "assignedIds")
    })

    test("allows 50 distinct alternatives and rejects 51; duplicates do not count", () => {
      accepts({ assignedIds: ids(MAX_FILTER_VALUES, (n) => `u_${n}`) })
      accepts({
        assignedIds: [...ids(MAX_FILTER_VALUES, (n) => `u_${n}`), "u_1"],
      })
      rejects(
        { assignedIds: ids(MAX_FILTER_VALUES + 1, (n) => `u_${n}`) },
        "assignedIds",
      )
    })

    test("user, team and unassigned alternatives combine in one request", () => {
      accepts({ assignedIds: ["u_1", "t_2", "unassigned"] })
    })
  })

  describe("empty and absent forms of optional array filters", () => {
    const ARRAY_FIELDS = [
      "tagIds",
      "excludeTagIds",
      "assignedIds",
      "orderStatuses",
      "excludeOrderStatuses",
      "postIds",
      "excludePostIds",
      "adIds",
      "websiteUrls",
      "websiteParams",
    ]

    test.each(
      ARRAY_FIELDS.flatMap((field) => [
        [field, undefined],
        [field, null],
        [field, ""],
        [field, []],
      ]),
    )("%s = %j means the filter is absent", (field, value) => {
      accepts({ [field as string]: value })
    })

    test("an empty list is dropped and never counts as a conflicting partner", () => {
      accepts({ tagIds: [], untagged: true })
      accepts({ postIds: [], postSourceMode: "commentThread" })
      accepts({ adIds: [], adProviders: ["meta"] })
      accepts({ tagIds: [], tagMatch: undefined })
      rejects({ tagIds: [], tagMatch: "any" }, "tagMatch")
    })

    test.each([
      ["tagIds", "an object", {}],
      ["assignedIds", "a number", 7],
      ["adIds", "a boolean", true],
    ])("%s rejects %s instead of ignoring it", (field, _label, value) => {
      rejects({ [field]: value }, field)
    })
  })

  describe("boolean filters", () => {
    const FIELDS = [
      "untagged",
      "hasOrder",
      "hasPhone",
      "hasEmail",
      "orderMarked",
    ]

    test.each(
      FIELDS.flatMap((field) =>
        [true, false, "true", "false"].map((value) => [field, value]),
      ),
    )("%s accepts %j", (field, value) => {
      accepts({ [field as string]: value })
    })

    test.each(
      FIELDS.flatMap((field) =>
        ["0", "1", "TRUE", "False", "yes", "", 0, 1, null, []].map((value) => [
          field,
          value,
        ]),
      ),
    )("%s rejects %j", (field, value) => {
      rejects({ [field as string]: value }, field as string)
    })

    test("orderMarked=false still limits the list to comment conversations", () => {
      rejects({ orderMarked: false, kind: "direct" }, "kind")
    })
  })

  describe("enum filters", () => {
    const ENUMS: {
      field: string
      values: readonly string[]
      companion: (value: string) => Query
    }[] = [
      { field: "kind", values: inboxListKinds.options, companion: () => ({}) },
      {
        field: "replyState",
        values: inboxReplyStates.options,
        companion: () => ({}),
      },
      {
        field: "order",
        values: inboxListOrders.options,
        companion: () => ({ replyState: "unreplied" }),
      },
      {
        field: "resolution",
        values: inboxResolutions.options,
        companion: () => ({}),
      },
      {
        field: "tagMatch",
        values: inboxTagMatches.options,
        companion: () => ({ tagIds: ["1"] }),
      },
      {
        field: "postSourceMode",
        values: inboxPostSourceModes.options,
        companion: (value) =>
          value === "privateReplyDm" ? { postIds: ["1"] } : {},
      },
      {
        field: "adMatch",
        values: contactActivityMatches.options,
        companion: () => ({ adIds: ["1"] }),
      },
      {
        field: "adRelation",
        values: inboxSourceRelations.options,
        companion: () => ({ adIds: ["1"] }),
      },
      {
        field: "websiteMatch",
        values: contactActivityMatches.options,
        companion: () => ({ websiteUrls: [webPage(1)] }),
      },
      {
        field: "websiteRelation",
        values: inboxSourceRelations.options,
        companion: () => ({ websiteUrls: [webPage(1)] }),
      },
      {
        field: "recommendation",
        values: reviewRecommendationFilters.options,
        companion: () => ({}),
      },
      {
        field: "privateReplyStatus",
        values: inboxPrivateReplyStatuses.options,
        companion: () => ({}),
      },
      {
        field: "postLiveState",
        values: conversationSourcePostLiveStates.options,
        companion: () => ({}),
      },
      {
        field: "aiState",
        values: inboxAiStates.options,
        companion: () => ({}),
      },
      {
        field: "providerAiState",
        values: inboxProviderAiStates.options,
        companion: () => ({}),
      },
      {
        field: "dateField",
        values: inboxDateFields.options,
        companion: () => ({ from: FROM, to: TO_ONE_DAY }),
      },
      {
        field: "botCategory",
        values: conversationBotCategories.options,
        companion: () => ({}),
      },
      { field: "channel", values: channelTypes.options, companion: () => ({}) },
    ]

    test.each(
      ENUMS.flatMap(({ field, values, companion }) =>
        values.map((value) => [field, value, companion(value)] as const),
      ),
    )("%s accepts the declared value %s", (field, value, companion) => {
      accepts({ ...companion, [field]: value })
    })

    test.each(
      ENUMS.flatMap(({ field, values, companion }) =>
        [
          "",
          "notAValue",
          (values[0] ?? "").toUpperCase(),
          ` ${values[0] ?? ""}`,
          null,
          1,
        ].map((value) => [field, value, companion(values[0] ?? "")] as const),
      ),
    )("%s rejects %j", (field, value, companion) => {
      rejects({ ...companion, [field]: value }, field)
    })
  })

  describe("keyword", () => {
    test.each([
      [200, true],
      [199, true],
      [201, false],
    ])("%i characters is accepted: %s", (length, ok) => {
      const query = { keyword: "k".repeat(length) }
      if (ok) {
        accepts(query)
      } else {
        rejects(query, "keyword")
      }
    })

    test("blank and whitespace-only keywords are accepted as sent", () => {
      accepts({ keyword: "" })
      accepts({ keyword: "   " })
      accepts({ keyword: "a   b" })
    })

    test("unicode counts characters, not bytes", () => {
      accepts({ keyword: "é".repeat(200) })
      rejects({ keyword: "é".repeat(201) }, "keyword")
    })

    test.each([[1], [{}], [[]]])("rejects the non-string %j", (value) => {
      rejects({ keyword: value }, "keyword")
    })
  })

  describe.skipIf(!paged)("perPage", () => {
    test.each([
      [1],
      [20],
      [50],
      [500],
      ["20"],
      ["5e2"],
      [null],
      [undefined],
    ])("accepts %j", (value) => {
      accepts({ perPage: value })
    })

    test.each([
      [0],
      [501],
      ["1e3"],
      [Number.MAX_SAFE_INTEGER],
      [-1],
      [1.5],
      ["1.5"],
      [""],
      ["abc"],
      ["Infinity"],
      [Number.MAX_SAFE_INTEGER + 1],
      [1e21],
      [{}],
    ])("rejects %j", (value) => {
      rejects({ perPage: value }, "perPage")
    })
  })

  describe.skipIf(!paged)("sort is deprecated and never rejects", () => {
    test.each([
      ["a valid descending sort", [{ id: "createdAt", desc: true }]],
      ["a valid ascending sort", [{ id: "createdAt", desc: false }]],
      ["malformed JSON", "{not json"],
      ["a URL-encoded value", encodeURIComponent('[{"id":"x","desc":true}]')],
      ["null", null],
      ["a number", 7],
    ])("accepts %s", (_label, sort) => {
      accepts({ sort })
    })
  })

  describe("hour window", () => {
    const window = (hourFrom: unknown, hourTo: unknown) => ({
      ...range,
      hourFrom,
      hourTo,
      timezone: "Asia/Ho_Chi_Minh",
    })

    test.each([
      [0, 1],
      [23, 24],
      [0, 24],
      ["9", "17"],
      [8, 9],
    ])("accepts %j to %j", (from, to) => {
      accepts(window(from, to))
    })

    test.each([
      [24, 24, "hourTo"],
      [24, 0, "hourTo"],
      [1, 1, "hourTo"],
      [17, 9, "hourTo"],
      [25, 26, "hourFrom"],
      [-1, 5, "hourFrom"],
      [0, 25, "hourTo"],
      [1.5, 5, "hourFrom"],
      [0, 2.5, "hourTo"],
      ["", 5, "hourFrom"],
      [0, "", "hourTo"],
      ["abc", 5, "hourFrom"],
      [null, 5, "hourFrom"],
    ])("rejects %j to %j on %s", (from, to, path) => {
      rejects(window(from, to), path)
    })

    test.each([
      ["hourFrom alone", { hourFrom: 1 }],
      ["hourTo alone", { hourTo: 2 }],
      ["timezone alone", { timezone: "Asia/Ho_Chi_Minh" }],
      ["both hours without a timezone", { hourFrom: 1, hourTo: 2 }],
      ["a timezone and one hour", { hourFrom: 1, timezone: "UTC" }],
    ])("rejects %s", (_label, extra) => {
      rejects({ ...range, ...extra }, "hourFrom")
    })

    test("an hour window needs the date range", () => {
      rejects({ hourFrom: 1, hourTo: 2, timezone: "UTC" }, "hourFrom")
      rejects(
        { dateField: "created", hourFrom: 1, hourTo: 2, timezone: "UTC" },
        "hourFrom",
      )
    })

    test.each([
      ["Mars/Base"],
      [""],
      ["UTC+7"],
      [1],
    ])("rejects the timezone %j", (timezone) => {
      rejects({ ...window(1, 2), timezone }, "timezone")
    })

    test.each([
      ["Asia/Ho_Chi_Minh"],
      ["UTC"],
      ["America/New_York"],
    ])("accepts the IANA timezone %s", (timezone) => {
      accepts({ ...window(1, 2), timezone })
    })
  })

  describe("date range", () => {
    test("92 days exactly passes for updated, one millisecond more does not", () => {
      accepts({ dateField: "updated", from: FROM, to: toAfterDays(92) })
      rejects(
        { dateField: "updated", from: FROM, to: toAfterDays(92, 1) },
        "to",
      )
    })

    test("a created range without an hour window has no length limit", () => {
      accepts({ dateField: "created", from: FROM, to: toAfterDays(400) })
    })

    test("a created range with an hour window is held to 92 days", () => {
      const window = { hourFrom: 1, hourTo: 2, timezone: "UTC" }
      accepts({
        dateField: "created",
        from: FROM,
        to: toAfterDays(92),
        ...window,
      })
      rejects(
        {
          dateField: "created",
          from: FROM,
          to: toAfterDays(92, 1),
          ...window,
        },
        "to",
      )
    })

    test("a 92 day range that spans a DST change is measured in 24h days", () => {
      // US clocks went forward on 2026-03-08: the span is 92 x 24h in UTC.
      accepts({
        dateField: "updated",
        from: "2026-03-01T00:00:00-05:00",
        to: new Date(
          Date.parse("2026-03-01T05:00:00Z") + 92 * DAY_MS,
        ).toISOString(),
      })
    })

    test("equal instants written with different offsets are an empty range", () => {
      rejects(
        {
          dateField: "created",
          from: "2026-01-01T01:00:00+01:00",
          to: "2026-01-01T00:00:00Z",
        },
        "from",
      )
    })

    test("from after to and from equal to are rejected on from", () => {
      rejects({ dateField: "created", from: TO_ONE_DAY, to: FROM }, "from")
      rejects({ dateField: "created", from: FROM, to: FROM }, "from")
    })

    test.each([
      ["from alone", { from: FROM }],
      ["to alone", { to: TO_ONE_DAY }],
      ["dateField alone", { dateField: "created" }],
      ["dateField and from", { dateField: "created", from: FROM }],
      ["dateField and to", { dateField: "created", to: TO_ONE_DAY }],
      ["from and to", { from: FROM, to: TO_ONE_DAY }],
    ])("rejects %s: the three go together", (_label, query) => {
      rejects(query, "dateField")
    })

    test.each([
      ["a date without an offset", "2026-03-01T00:00:00"],
      ["a date only", "2026-03-01"],
      ["a non-existent calendar day", "2026-02-30T00:00:00Z"],
      ["a non-leap Feb 29", "2026-02-29T00:00:00Z"],
      ["an hour of 24 with minutes", "2026-03-01T24:30:00Z"],
      ["text", "tomorrow"],
      ["an empty string", ""],
      ["a number", 1_772_323_200_000],
      ["null", null],
    ])("rejects %s as from", (_label, from) => {
      rejects({ dateField: "created", from, to: TO_ONE_DAY }, "from")
    })

    test.each([
      ["Z", "2028-02-29T00:00:00Z"],
      ["a positive offset", "2028-02-29T00:00:00+07:00"],
      ["a negative offset", "2028-02-28T12:00:00-05:00"],
      ["fractional seconds", "2028-02-29T00:00:00.123Z"],
    ])("accepts a leap day or offset form: %s", (_label, from) => {
      accepts({ dateField: "created", from, to: "2028-03-02T00:00:00Z" })
    })
  })

  describe("source filters", () => {
    test("adIds: positive signed-bigint values only", () => {
      accepts({ adIds: ["1"] })
      accepts({ adIds: ["9223372036854775807"] })
      for (const bad of [
        "0",
        "007",
        "9223372036854775808",
        "-1",
        "1.5",
        "x",
        "",
      ]) {
        rejects({ adIds: [bad] }, "adIds")
      }
    })

    test("adIds: 50 distinct values pass, 51 do not", () => {
      accepts({ adIds: ids(MAX_FILTER_VALUES) })
      rejects({ adIds: ids(MAX_FILTER_VALUES + 1) }, "adIds")
    })

    test("adMatch=all: 10 values pass, 11 are refused on adMatch; any keeps 50", () => {
      accepts({ adIds: ids(MAX_ALL_MATCH_VALUES), adMatch: "all" })
      rejects(
        { adIds: ids(MAX_ALL_MATCH_VALUES + 1), adMatch: "all" },
        "adMatch",
      )
      accepts({ adIds: ids(MAX_FILTER_VALUES), adMatch: "any" })
      accepts({ adIds: ids(MAX_FILTER_VALUES) })
    })

    test("adMatch=all counts distinct values: 11 inputs with a duplicate pass", () => {
      accepts({
        adIds: [...ids(MAX_ALL_MATCH_VALUES), "1"],
        adMatch: "all",
      })
    })

    test("adProviders accepts each platform and rejects others", () => {
      accepts({ adProviders: ["meta"] })
      accepts({ adProviders: ["meta", "google"], adMatch: "all" })
      accepts({ adProviders: ["tiktok"] })
      rejects({ adProviders: ["snapchat"] }, "adProviders")
      rejects({ adProviders: ["Meta"] }, "adProviders")
    })

    test("websiteUrls: raw input of 2000 characters passes, 2001 does not", () => {
      const withQuery = (length: number) =>
        `https://a.test/?${"q".repeat(length - "https://a.test/?".length)}`
      accepts({ websiteUrls: [withQuery(2000)] })
      rejects({ websiteUrls: [withQuery(2001)] }, "websiteUrls")
    })

    test("websiteUrls: the canonical page is at most 400 bytes", () => {
      const prefix = "https://a.test/"
      accepts({ websiteUrls: [prefix + "x".repeat(400 - prefix.length)] })
      rejects(
        { websiteUrls: [prefix + "x".repeat(401 - prefix.length)] },
        "websiteUrls",
      )
    })

    test.each([
      ["ftp://a.test/x"],
      ["javascript:alert(1)"],
      ["a.test/x"],
      ["not a url"],
      [""],
    ])("websiteUrls refuses %j", (raw) => {
      // An empty member is the one input that is not a refusal path of the
      // canonicaliser: it must still never be silently dropped.
      rejects({ websiteUrls: [raw] }, "websiteUrls")
    })

    test("websiteUrls: spellings of one page collapse before the all-count", () => {
      const spellings = [
        "https://a.test/x",
        "https://A.TEST/x",
        "https://a.test:443/x",
        "https://a.test/x#frag",
        "https://a.test/x?y=1",
        ...ids(MAX_ALL_MATCH_VALUES - 1, webPage),
      ]
      accepts({ websiteUrls: spellings, websiteMatch: "all" })
    })

    test.each([
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_content",
      "utm_term",
      "ref",
    ])("websiteParams accepts the name %s", (name) => {
      accepts({ websiteParams: [`${name}=v`] })
    })

    test.each([
      ["utm_x=1"],
      ["fbclid=1"],
      ["utm_source="],
      ["utm_source"],
      ["=v"],
      [""],
    ])("websiteParams refuses %j", (raw) => {
      rejects({ websiteParams: [raw] }, "websiteParams")
    })

    test("websiteParams: 200 bytes pass, 201 do not, and bytes are not characters", () => {
      accepts({ websiteParams: [`utm_source=${"x".repeat(200)}`] })
      rejects(
        { websiteParams: [`utm_source=${"x".repeat(201)}`] },
        "websiteParams",
      )
      accepts({ websiteParams: [`utm_source=${"é".repeat(100)}`] })
      rejects(
        { websiteParams: [`utm_source=${"é".repeat(101)}`] },
        "websiteParams",
      )
    })

    test("websiteUrls and websiteParams: 50 distinct each pass, 51 do not", () => {
      accepts({ websiteUrls: ids(MAX_FILTER_VALUES, webPage) })
      rejects(
        { websiteUrls: ids(MAX_FILTER_VALUES + 1, webPage) },
        "websiteUrls",
      )
      accepts({ websiteParams: ids(MAX_FILTER_VALUES, webParam) })
      rejects(
        { websiteParams: ids(MAX_FILTER_VALUES + 1, webParam) },
        "websiteParams",
      )
    })

    test("websiteMatch=any keeps 50 per array (50 + 50 passes)", () => {
      accepts({
        websiteUrls: ids(MAX_FILTER_VALUES, webPage),
        websiteParams: ids(MAX_FILTER_VALUES, webParam),
        websiteMatch: "any",
      })
    })

    test("websiteMatch=all counts pages and parameters together: 5 + 5 pass, 5 + 6 do not", () => {
      accepts({
        websiteUrls: ids(5, webPage),
        websiteParams: ids(5, webParam),
        websiteMatch: "all",
      })
      rejects(
        {
          websiteUrls: ids(5, webPage),
          websiteParams: ids(6, webParam),
          websiteMatch: "all",
        },
        "websiteMatch",
      )
    })
    test("one bad value refuses the whole array", () => {
      rejects({ websiteUrls: ["https://a.test/a", "nope"] }, "websiteUrls")
    })

    test("a match and relation mode is fine with its values", () => {
      accepts({ adIds: ["7"], adMatch: "all", adRelation: "origin" })
      accepts({
        websiteParams: ["ref=x"],
        websiteMatch: "all",
        websiteRelation: "origin",
      })
    })

    test("a source filter combines with the other filters of direct conversations", () => {
      accepts({
        adIds: ["7"],
        websiteUrls: ["https://a.test/a"],
        postSourceMode: "privateReplyDm",
        postIds: ["5"],
        aiState: "handling",
        hasPhone: true,
      })
    })
  })

  describe("assignedId (legacy) and botEnabled", () => {
    test.each([
      [null],
      [""],
      ["u_1"],
      ["t_1"],
      ["x"],
    ])("assignedId accepts %j on its own", (assignedId) => {
      accepts({ assignedId })
    })

    test.each([
      [null],
      [""],
      ["u_1"],
      ["unassigned"],
    ])("assignedId=%j with assignedIds is refused on assignedIds", (assignedId) => {
      rejects({ assignedId, assignedIds: ["u_1"] }, "assignedIds")
    })

    test("assignedId with an empty assignedIds is not a conflict", () => {
      accepts({ assignedId: "u_1", assignedIds: [] })
    })

    test.each([[1], [{}], [[]]])("assignedId rejects %j", (assignedId) => {
      rejects({ assignedId }, "assignedId")
    })

    test.each([
      [true],
      [false],
      [null],
      [undefined],
    ])("botEnabled accepts %j", (botEnabled) => {
      accepts({ botEnabled })
    })

    test.each([
      ["yes"],
      [1],
      [0],
      [{}],
    ])("botEnabled rejects %j", (botEnabled) => {
      rejects({ botEnabled }, "botEnabled")
    })

    test.each([
      [{ botCategory: "bot" }, "aiState"],
      [{ botCategory: "human" }, "aiState"],
      [{ botEnabled: true }, "aiState"],
      [{ botEnabled: false }, "aiState"],
    ])("aiState with %j is refused on %s", (bot, path) => {
      rejects({ aiState: "handling", ...bot }, path)
    })

    test.each([
      [{ botCategory: "all" }],
      [{ botEnabled: null }],
      [{}],
    ])("aiState with %j restricts nothing extra and passes", (bot) => {
      accepts({ aiState: "handling", ...bot })
    })

    test("providerAiState is independent of the local bot filters", () => {
      accepts({
        providerAiState: "handling",
        botCategory: "bot",
        botEnabled: true,
      })
    })
  })

  describe("status and tags", () => {
    test.each([
      "noAdminReply",
      "unread",
      "followUp",
      "archived",
      "blocked",
      "slaBreaching",
      "slaBreached",
    ])("tags and status accept %s", (value) => {
      // `archived` needs a closed resolution, which is the default for it.
      accepts({ tags: [value], resolution: "closed" })
      accepts({ status: [value] })
    })

    test.each([
      [["nope"]],
      [["Unread"]],
      [[""]],
      [[1]],
    ])("tags and status reject %j", (value) => {
      rejects({ tags: value }, "tags")
      rejects({ status: value }, "status")
    })

    test("status is validated and then ignored", () => {
      accepts({ tags: ["unread"], status: ["archived"] })
    })
  })
})

describe("public query transport of tags", () => {
  test.each([
    ["an empty JSON array", "[]"],
    ["an empty array", []],
    ["the empty string", ""],
  ])("tags as %s is no restriction", (_label, tags) => {
    expect(publicOnly.parse({ tags })).toEqual({ success: true, paths: [] })
  })

  test.each([
    ["a JSON string", '["unread","blocked"]'],
    ["a URL-encoded JSON string", encodeURIComponent('["unread","blocked"]')],
    ["bracket values", ["unread", "blocked"]],
    ["one JSON string in an array", ['["unread","blocked"]']],
  ])("tags and status accept %s and agree", (_label, value) => {
    expect(publicOnly.parse({ tags: value, status: value }).success).toBe(true)
  })

  test.each([
    ["a bare word", "unread"],
    ["unterminated JSON", "[unread"],
    ["a JSON object", '{"a":1}'],
    ["a number", "7"],
  ])("tags as %s is refused on tags, never dropped", (_label, value) => {
    const result = publicOnly.parse({ tags: value })
    expect(result.success).toBe(false)
    expect(result.paths).toContain("tags")
  })
})

describe("every conflicting filter pair rejects on the documented field", () => {
  const surfaces = SURFACES

  const COMMENT_ONLY: [string, Query][] = [
    ["postIds", { postIds: ["1"] }],
    ["excludePostIds", { excludePostIds: ["1"] }],
    ["postSourceMode=commentThread", { postSourceMode: "commentThread" }],
    ["orderMarked", { orderMarked: true }],
    ["orderMarked=false", { orderMarked: false }],
    ["privateReplyStatus", { privateReplyStatus: "sent" }],
    ["postLiveState", { postLiveState: "live" }],
  ]
  const DIRECT_ONLY: [string, Query, string][] = [
    ["aiState", { aiState: "handling" }, "aiState"],
    ["providerAiState", { providerAiState: "handling" }, "providerAiState"],
    ["adIds", { adIds: ["1"] }, "adIds"],
    ["adProviders", { adProviders: ["meta"] }, "adProviders"],
    ["websiteUrls", { websiteUrls: [webPage(1)] }, "websiteUrls"],
    ["websiteParams", { websiteParams: [webParam(1)] }, "websiteParams"],
  ]

  describe.each(surfaces)("$name", ({ parse }) => {
    test.each(
      COMMENT_ONLY.flatMap(([commentLabel, comment]) =>
        DIRECT_ONLY.map(
          ([directLabel, direct, path]) =>
            [commentLabel, directLabel, comment, direct, path] as const,
        ),
      ),
    )("%s with %s is refused on the direct field", (_c, _d, comment, direct, path) => {
      const result = parse({ ...comment, ...direct })
      expect(result.success).toBe(false)
      expect(result.paths).toContain(path)
    })

    test.each(
      COMMENT_ONLY.flatMap(([commentLabel, comment]) =>
        DIRECT_ONLY.map(
          ([directLabel, direct, path]) =>
            [commentLabel, directLabel, comment, direct, path] as const,
        ),
      ),
    )("%s with %s is refused on recommendation when a review is asked for", (_c, _d, comment, direct) => {
      expect(
        parse({ ...comment, ...direct, recommendation: "positive" }).paths,
      ).toContain("recommendation")
    })

    test.each<[string, Query[]]>([
      ["comment-only", COMMENT_ONLY.map(([, query]) => query)],
      ["direct-only", DIRECT_ONLY.map(([, query]) => query)],
    ])("recommendation with a %s filter is refused on recommendation", (_group, queries) => {
      for (const query of queries) {
        expect(parse({ ...query, recommendation: "negative" }).paths).toContain(
          "recommendation",
        )
      }
    })

    // kind x every field that implies a conversation kind
    const IMPLIES: [string, Query, "direct" | "comment" | "review"][] = [
      ["postIds", { postIds: ["1"] }, "comment"],
      ["excludePostIds", { excludePostIds: ["1"] }, "comment"],
      [
        "postSourceMode=commentThread",
        { postSourceMode: "commentThread" },
        "comment",
      ],
      ["orderMarked", { orderMarked: true }, "comment"],
      ["orderMarked=false", { orderMarked: false }, "comment"],
      ["privateReplyStatus", { privateReplyStatus: "notSent" }, "comment"],
      ["postLiveState", { postLiveState: "notLive" }, "comment"],
      ["aiState", { aiState: "paused" }, "direct"],
      ["providerAiState", { providerAiState: "turnedOff" }, "direct"],
      ["adIds", { adIds: ["1"] }, "direct"],
      ["adProviders", { adProviders: ["google"] }, "direct"],
      ["websiteUrls", { websiteUrls: [webPage(1)] }, "direct"],
      ["websiteParams", { websiteParams: [webParam(1)] }, "direct"],
      [
        "postSourceMode=privateReplyDm",
        { postSourceMode: "privateReplyDm", postIds: ["1"] },
        "direct",
      ],
      ["recommendation", { recommendation: "unknown" }, "review"],
    ]

    test.each(
      IMPLIES.flatMap(([label, query, implied]) =>
        [undefined, "direct", "comment", "review"].map(
          (kind) => [label, kind, query, implied] as const,
        ),
      ),
    )("kind x %s: kind=%s", (_label, kind, query, implied) => {
      const result = parse({ ...query, ...(kind ? { kind } : {}) })
      if (kind === undefined || kind === implied) {
        expect(result).toEqual({ success: true, paths: [] })
      } else {
        expect(result.success).toBe(false)
        expect(result.paths).toContain("kind")
      }
    })

    test.each([
      [
        "tag in include and exclude",
        { tagIds: ["1"], excludeTagIds: ["1", "2"] },
        "excludeTagIds",
      ],
      [
        "post in include and exclude",
        { postIds: ["1"], excludePostIds: ["1"] },
        "excludePostIds",
      ],
      [
        "status in include and exclude",
        { orderStatuses: ["pending"], excludeOrderStatuses: ["pending"] },
        "excludeOrderStatuses",
      ],
      ["untagged with tagIds", { untagged: true, tagIds: ["1"] }, "untagged"],
      ["tagMatch without tagIds", { tagMatch: "any" }, "tagMatch"],
      [
        "tagMatch with only excluded tags",
        { tagMatch: "all", excludeTagIds: ["1"] },
        "tagMatch",
      ],
      [
        "hasOrder=false with orderStatuses",
        { hasOrder: false, orderStatuses: ["pending"] },
        "hasOrder",
      ],
      [
        "archived with resolution=open",
        { tags: ["archived"], resolution: "open" },
        "resolution",
      ],
      [
        "archived with resolution=all",
        { tags: ["archived"], resolution: "all" },
        "resolution",
      ],
      [
        "waitingLongest without replyState",
        { order: "waitingLongest" },
        "order",
      ],
      [
        "legacy noAdminReply does not stand in for replyState",
        { order: "waitingLongest", tags: ["noAdminReply"] },
        "order",
      ],
      [
        "adIds with adProviders",
        { adIds: ["1"], adProviders: ["meta"] },
        "adProviders",
      ],
      ["adMatch without a source", { adMatch: "all" }, "adMatch"],
      ["adRelation without a source", { adRelation: "origin" }, "adRelation"],
      [
        "websiteMatch without a source",
        { websiteMatch: "all" },
        "websiteMatch",
      ],
      [
        "websiteRelation without a source",
        { websiteRelation: "origin" },
        "websiteRelation",
      ],
      [
        "privateReplyDm without postIds",
        { postSourceMode: "privateReplyDm" },
        "postSourceMode",
      ],
      [
        "privateReplyDm with excludePostIds",
        {
          postSourceMode: "privateReplyDm",
          postIds: ["1"],
          excludePostIds: ["2"],
        },
        "excludePostIds",
      ],
      [
        "privateReplyDm with a comment marker",
        {
          postSourceMode: "privateReplyDm",
          postIds: ["1"],
          orderMarked: false,
        },
        "postSourceMode",
      ],
      [
        "providerAiState on a channel without routing",
        { providerAiState: "handling", channel: "webchat" },
        "channel",
      ],
      [
        "providerAiState=turnedOff on a channel without routing",
        { providerAiState: "turnedOff", channel: "webchat" },
        "providerAiState",
      ],
    ] as [
      string,
      Query,
      string,
    ][])("%s is refused on %s", (_label, query, path) => {
      const result = parse(query)
      expect(result.success).toBe(false)
      expect(result.paths).toContain(path)
    })

    test.each([
      [
        "untagged with only excluded tags",
        { untagged: true, excludeTagIds: ["1"] },
      ],
      ["untagged=false with tagIds", { untagged: false, tagIds: ["1"] }],
      [
        "hasOrder=true with orderStatuses",
        { hasOrder: true, orderStatuses: ["pending"] },
      ],
      [
        "hasOrder=false with excluded statuses",
        { hasOrder: false, excludeOrderStatuses: ["pending"] },
      ],
      [
        "archived with resolution=closed",
        { tags: ["archived"], resolution: "closed" },
      ],
      ["archived with no resolution", { tags: ["archived"] }],
      [
        "waitingLongest with replyState",
        { order: "waitingLongest", replyState: "readNoReply" },
      ],
      [
        "providerAiState on omnichannel",
        { providerAiState: "turnedOff", channel: "omnichannel" },
      ],
      [
        "postIds with privateReplyDm",
        { postSourceMode: "privateReplyDm", postIds: ["1"] },
      ],
      [
        "excluding every kind of post alone",
        { excludePostIds: ["1"], kind: "comment" },
      ],
    ] as [string, Query][])("%s is allowed", (_label, query) => {
      expect(parse(query)).toEqual({ success: true, paths: [] })
    })

    test.each([
      [
        "adMatch=all with 11 values",
        { adIds: ids(MAX_ALL_MATCH_VALUES + 1), adMatch: "all" },
        "adMatch",
      ],
      [
        "websiteMatch=all with 11 values across pages and parameters",
        {
          websiteUrls: ids(6, webPage),
          websiteParams: ids(5, webParam),
          websiteMatch: "all",
        },
        "websiteMatch",
      ],
      [
        "an hour window longer than 92 days",
        {
          dateField: "created",
          from: FROM,
          to: toAfterDays(93),
          hourFrom: 1,
          hourTo: 2,
          timezone: "UTC",
        },
        "to",
      ],
      [
        "an updated range longer than 92 days",
        { dateField: "updated", from: FROM, to: toAfterDays(93) },
        "to",
      ],
    ] as [
      string,
      Query,
      string,
    ][])("%s is refused on %s", (_label, query, path) => {
      const result = parse(query)
      expect(result.success).toBe(false)
      expect(result.paths).toContain(path)
    })
  })
})

describe("source filter values as the private list schema reads them", () => {
  // These read the parsed data, which the three-surface parsers do not return.
  const parseData = (query: Query) =>
    listConversationsRequest.safeParse({ workspaceId: "1", ...query })

  test.each([
    ["https://a.test:443/x", "https://a.test/x"],
    ["http://a.test:80/x", "http://a.test/x"],
    ["HTTPS://A.TEST/Path?x=1#frag", "https://a.test/Path"],
    ["https://user:pw@a.test/x", "https://a.test/x"],
    ["https://bücher.de/x", "https://xn--bcher-kva.de/x"],
    ["https://a.test/a%2Cb", "https://a.test/a%2Cb"],
  ])("websiteUrls canonicalises %s", (raw, canonical) => {
    const result = parseData({ websiteUrls: [raw] })
    expect(result.success).toBe(true)
    expect(result.data?.websiteUrls).toEqual([canonical])
  })

  test.each([
    ["a literal plus", "ref=a+b"],
    ["a percent escape", "ref=a%20b"],
    ["an equals sign", "ref=a=b"],
    ["a comma", "ref=a,b"],
  ])("websiteParams keeps %s exactly as sent (no percent decoding)", (_label, raw) => {
    const result = parseData({ websiteParams: [raw] })
    expect(result.data?.websiteParams).toEqual([raw])
  })

  test("an input over the length limit is refused for its length as sent", () => {
    const result = parseData({
      websiteUrls: [`https://example.com/?${"a".repeat(2000)}`],
    })

    const [issue] = result.error?.issues ?? []
    expect(issue?.path[0]).toBe("websiteUrls")
    expect(issue?.message).toContain("characters as sent")
    expect(issue?.message).not.toContain("400 bytes")
  })

  test("a single value in the bracketless form is an array of one", () => {
    expect(parseData({ adIds: "7" }).data?.adIds).toEqual(["7"])
  })

  test("two spellings of one ad or page are one value", () => {
    const result = parseData({
      websiteUrls: ["https://example.com/a", "https://EXAMPLE.com/a?x=1"],
      adIds: ["7", "7"],
    })

    expect(result.data?.websiteUrls).toEqual(["https://example.com/a"])
    expect(result.data?.adIds).toEqual(["7"])
  })
})

describe("membership recheck conversationIds", () => {
  const recheck = (conversationIds: unknown) =>
    recheckConversationMembershipRequest.safeParse({
      workspaceId: "1",
      conversationIds,
    })

  test("accepts 1 and 50 ids, rejects 0 and 51", () => {
    expect(recheck(ids(1)).success).toBe(true)
    expect(recheck(ids(50)).success).toBe(true)
    expect(recheck([]).success).toBe(false)
    expect(recheck(ids(51)).success).toBe(false)
  })

  test("the cap is on the input: 51 inputs fail even when they are duplicates", () => {
    expect(recheck(Array.from({ length: 51 }, () => "1")).success).toBe(false)
    expect(recheck(Array.from({ length: 50 }, () => "1")).success).toBe(true)
  })

  test.each([
    [digits(19)],
    ["-1"],
    ["1.5"],
    [""],
    ["abc"],
    [1],
    [null],
  ])("rejects the id %j", (id) => {
    expect(recheck([id]).success).toBe(false)
  })

  test("rejects a missing or non-array conversationIds", () => {
    expect(
      recheckConversationMembershipRequest.safeParse({ workspaceId: "1" })
        .success,
    ).toBe(false)
    expect(recheck("1").success).toBe(false)
  })

  test("a missing or malformed workspaceId is rejected", () => {
    for (const workspaceId of [undefined, "", "abc", "-1"]) {
      expect(
        recheckConversationMembershipRequest.safeParse({
          workspaceId,
          conversationIds: ["1"],
        }).success,
      ).toBe(false)
    }
  })
})
