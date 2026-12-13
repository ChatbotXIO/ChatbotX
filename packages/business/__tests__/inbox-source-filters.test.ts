import { describe, expect, test } from "vitest"
import {
  buildSourceFilters,
  websiteSourceValues,
} from "../src/conversation/inbox-source-filters"

const unscoped = (referenceId: string) => ({
  parentReferenceId: "0",
  referenceId,
})

const row = (
  referenceType: "webPage" | "webParam",
  value: string,
  id: string,
) => ({ id, referenceType, value })

const PAGE = "https://example.com/pricing"
const OTHER_PAGE = "https://example.com/blog"
const PARAM = "utm_source=newsletter"

const dictionary = [
  row("webPage", PAGE, "11"),
  row("webPage", OTHER_PAGE, "12"),
  row("webParam", PARAM, "21"),
]

describe("buildSourceFilters — ads", () => {
  test.each([
    ["touch", "clickedAd"],
    ["origin", "originatedFromAd"],
  ] as const)("ad ids under %s read %s", (adRelation, field) => {
    expect(
      buildSourceFilters({ adIds: ["7", "8"], adMatch: "all", adRelation }, []),
    ).toEqual([
      {
        match: "all",
        clauses: [{ field, references: [unscoped("7"), unscoped("8")] }],
      },
    ])
  })

  test.each([
    ["touch", "clickedAdProvider"],
    ["origin", "originatedFromAdProvider"],
  ] as const)("ad providers under %s read %s with the registry's fixed ids", (adRelation, field) => {
    expect(
      buildSourceFilters({ adProviders: ["meta", "google"], adRelation }, []),
    ).toEqual([
      {
        match: "any",
        clauses: [{ field, references: [unscoped("1"), unscoped("2")] }],
      },
    ])
  })

  test("default to any and touch", () => {
    expect(buildSourceFilters({ adIds: ["7"] }, [])).toEqual([
      {
        match: "any",
        clauses: [{ field: "clickedAd", references: [unscoped("7")] }],
      },
    ])
  })
})

describe("buildSourceFilters — website", () => {
  test("pages and parameters are one set, read through their dictionary ids", () => {
    expect(
      buildSourceFilters(
        { websiteUrls: [PAGE], websiteParams: [PARAM], websiteMatch: "all" },
        dictionary,
      ),
    ).toEqual([
      {
        match: "all",
        clauses: [
          { field: "visitedWebPage", references: [unscoped("11")] },
          { field: "visitedWebParam", references: [unscoped("21")] },
        ],
      },
    ])
  })

  test("origin reads the originatedFrom fields", () => {
    const [filter] = buildSourceFilters(
      { websiteUrls: [PAGE], websiteRelation: "origin" },
      dictionary,
    )

    expect(filter?.clauses).toEqual([
      { field: "originatedFromWebPage", references: [unscoped("11")] },
    ])
  })

  test("with any, a value missing from the dictionary matches nothing and the others still match", () => {
    const [filter] = buildSourceFilters(
      {
        websiteUrls: [PAGE, "https://example.com/never-seen"],
        websiteParams: ["ref=unknown"],
      },
      dictionary,
    )

    expect(filter?.clauses).toEqual([
      { field: "visitedWebPage", references: [unscoped("11")] },
      { field: "visitedWebParam", references: [] },
    ])
  })

  test("with all, one missing value makes the whole filter match nothing", () => {
    const [filter] = buildSourceFilters(
      {
        websiteUrls: [PAGE, "https://example.com/never-seen"],
        websiteParams: [PARAM],
        websiteMatch: "all",
      },
      dictionary,
    )

    expect(filter?.clauses.map(({ references }) => references)).toEqual([
      [],
      [],
    ])
  })

  test("a page and a parameter with the same text stay apart", () => {
    const [filter] = buildSourceFilters({ websiteParams: ["ref=x"] }, [
      row("webPage", "ref=x", "31"),
      row("webParam", "ref=x", "32"),
    ])

    expect(filter?.clauses).toEqual([
      { field: "visitedWebParam", references: [unscoped("32")] },
    ])
  })

  test("lists the dictionary values a request needs, pages first", () => {
    expect(
      websiteSourceValues({ websiteUrls: [PAGE], websiteParams: [PARAM] }),
    ).toEqual([
      { referenceType: "webPage", value: PAGE },
      { referenceType: "webParam", value: PARAM },
    ])
    expect(websiteSourceValues({ adIds: ["7"] })).toEqual([])
  })
})

describe("buildSourceFilters — private reply from a post", () => {
  test("reads privateReplyReceived for the posts, any of them", () => {
    expect(
      buildSourceFilters(
        { postSourceMode: "privateReplyDm", postIds: ["5", "6"] },
        [],
      ),
    ).toEqual([
      {
        match: "any",
        clauses: [
          {
            field: "privateReplyReceived",
            references: [unscoped("5"), unscoped("6")],
          },
        ],
      },
    ])
  })

  test("the comment-thread mode is not a source filter", () => {
    expect(
      buildSourceFilters(
        { postSourceMode: "commentThread", postIds: ["5"] },
        [],
      ),
    ).toEqual([])
    expect(buildSourceFilters({ postIds: ["5"] }, [])).toEqual([])
  })
})

describe("buildSourceFilters — combinations", () => {
  test("each source is its own filter, AND-ed by the list", () => {
    const filters = buildSourceFilters(
      {
        postSourceMode: "privateReplyDm",
        postIds: ["5"],
        adIds: ["7"],
        websiteUrls: [PAGE],
      },
      dictionary,
    )

    expect(filters.map(({ clauses }) => clauses[0]?.field)).toEqual([
      "privateReplyReceived",
      "clickedAd",
      "visitedWebPage",
    ])
  })

  test("no source field means no filter", () => {
    expect(buildSourceFilters({}, [])).toEqual([])
  })
})
