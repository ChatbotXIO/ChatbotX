import { PgDialect } from "drizzle-orm/pg-core"
import { afterEach, describe, expect, test } from "vitest"
import { env } from "../src/keys"
import { CONTACT_ACTIVITY_FILTERS } from "../src/partials/contact-activity"
import { buildContactActivityExistsSql } from "../src/queries/contact-filter/contact-activity"
import { conversationModel } from "../src/schema"

const dialect = new PgDialect()

const AD = CONTACT_ACTIVITY_FILTERS.clickedAd
const FLOW_NODE = CONTACT_ACTIVITY_FILTERS.executedStep

const reference = (referenceId: string) => ({
  parentReferenceId: "0",
  referenceId,
})

const PAGE = CONTACT_ACTIVITY_FILTERS.visitedWebPage
const PARAM = CONTACT_ACTIVITY_FILTERS.visitedWebParam
const ORIGIN_PAGE = CONTACT_ACTIVITY_FILTERS.originatedFromWebPage

type RenderInput = Partial<
  Omit<Parameters<typeof buildContactActivityExistsSql>[0], "clauses">
> & {
  config?: typeof AD
  references?: { parentReferenceId: string; referenceId: string }[]
}

const render = ({ config = AD, references, ...input }: RenderInput) =>
  dialect.sqlToQuery(
    buildContactActivityExistsSql({
      workspaceId: "42",
      contactId: conversationModel.contactId,
      clauses: [{ config, references }],
      ...input,
    }),
  )

const renderClauses = (
  clauses: Parameters<typeof buildContactActivityExistsSql>[0]["clauses"],
  match?: "any" | "all",
) =>
  dialect.sqlToQuery(
    buildContactActivityExistsSql({
      workspaceId: "42",
      contactId: conversationModel.contactId,
      clauses,
      match,
    }),
  )

const countOf = (text: string, part: string): number =>
  text.split(part).length - 1

describe("buildContactActivityExistsSql", () => {
  afterEach(() => {
    env.CONTACT_ACTIVITY_FILTERS_ENABLED = true
  })

  test("any is one EXISTS over every reference", () => {
    const query = render({ references: [reference("7"), reference("8")] })

    expect(countOf(query.sql, "EXISTS (")).toBe(1)
    expect(query.sql).toContain('a."referenceId" = ANY(ARRAY[')
    expect(query.params).toEqual(["42", "adClicked", "ad", "0", "7", "8"])
  })

  test("all is one EXISTS per reference, joined by AND", () => {
    const query = render({
      references: [reference("7"), reference("8"), reference("9")],
      match: "all",
    })

    expect(countOf(query.sql, "EXISTS (")).toBe(3)
    expect(countOf(query.sql, " AND EXISTS (")).toBe(2)
    expect(
      query.params.filter((param) => ["7", "8", "9"].includes(String(param))),
    ).toEqual(["7", "8", "9"])
  })

  test("all with one reference is a single unparenthesised EXISTS, like any", () => {
    const all = render({ references: [reference("7")], match: "all" })
    const any = render({ references: [reference("7")], match: "any" })

    expect(all.sql).toBe(any.sql)
    expect(all.sql.startsWith("EXISTS (")).toBe(true)
  })

  test("without references it is any activity of the field's type", () => {
    const query = render({})

    expect(query.sql).not.toContain('"referenceId"')
    expect(query.params).toEqual(["42", "adClicked", "ad"])
  })

  test("negate is the exact complement: NOT EXISTS, or NOT over all of them", () => {
    expect(
      render({ references: [reference("7")], negate: true }).sql.startsWith(
        "NOT EXISTS (",
      ),
    ).toBe(true)

    const all = render({
      references: [reference("7"), reference("8")],
      match: "all",
      negate: true,
    })
    expect(all.sql.startsWith("NOT (EXISTS (")).toBe(true)
  })

  test("a parent-scoped field matches the (parent, reference) pairs", () => {
    const query = render({
      config: FLOW_NODE,
      references: [{ parentReferenceId: "7", referenceId: "9" }],
    })

    expect(query.sql).toContain('(a."parentReferenceId", a."referenceId") IN')
  })

  test("it correlates on the contact and prunes by a bound workspace id", () => {
    const query = render({ references: [reference("7")] })

    expect(query.sql).toContain('a."workspaceId" = $1::bigint')
    expect(query.sql).toContain('a."contactId" = "Conversation"."contactId"')
  })

  test("an empty reference list matches nothing, whichever the mode", () => {
    for (const match of ["any", "all"] as const) {
      expect(render({ references: [], match }).sql).toBe("FALSE")
      expect(render({ references: [], match, negate: true }).sql).toBe("FALSE")
    }
  })

  describe("several clauses", () => {
    const page = { config: PAGE, references: [reference("1"), reference("2")] }
    const param = { config: PARAM, references: [reference("3")] }

    test("any of clauses of one activity type is one EXISTS that keeps each reference type with its own references", () => {
      const query = renderClauses([page, param])

      expect(countOf(query.sql, "EXISTS (")).toBe(1)
      expect(query.sql).toContain(") OR (")
      expect(query.params).toEqual([
        "42",
        "webPageVisited",
        "webPage",
        "0",
        "1",
        "2",
        "webParam",
        "0",
        "3",
      ])
    })

    test("any of clauses of different activity types is one EXISTS per type", () => {
      const query = renderClauses([
        page,
        { config: ORIGIN_PAGE, references: [reference("1")] },
      ])

      expect(countOf(query.sql, "EXISTS (")).toBe(2)
      expect(query.sql.startsWith("(EXISTS (")).toBe(true)
      expect(query.sql).toContain(") OR EXISTS (")
    })

    test("any leaves out a clause without references, as a FALSE alternative", () => {
      const query = renderClauses([{ config: PAGE, references: [] }, param])

      expect(query.sql.startsWith("EXISTS (")).toBe(true)
      expect(query.params).toEqual([
        "42",
        "webPageVisited",
        "webParam",
        "0",
        "3",
      ])
    })

    test("all is one EXISTS per reference of every clause", () => {
      const query = renderClauses([page, param], "all")

      expect(countOf(query.sql, "EXISTS (")).toBe(3)
      expect(
        query.params.filter((value) =>
          ["webPage", "webParam"].includes(String(value)),
        ),
      ).toEqual(["webPage", "webPage", "webParam"])
    })

    test("all with a clause that matches nothing matches nothing", () => {
      expect(
        renderClauses([page, { config: PARAM, references: [] }], "all").sql,
      ).toBe("FALSE")
    })

    test("no clause matches nothing", () => {
      expect(renderClauses([]).sql).toBe("FALSE")
      expect(renderClauses([], "all").sql).toBe("FALSE")
    })
  })

  test("the kill switch fails closed without reading the store", () => {
    env.CONTACT_ACTIVITY_FILTERS_ENABLED = false

    expect(render({ references: [reference("7")] }).sql).toBe("FALSE")
    expect(render({}).sql).toBe("FALSE")
  })
})
