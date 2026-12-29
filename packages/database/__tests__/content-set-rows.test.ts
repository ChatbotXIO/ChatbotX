import { describe, expect, test } from "vitest"
import {
  type ContentSet,
  type ContentSetCandidate,
  type ContentSetRow,
  contentSetRowSchema,
  contentSetRowsSchema,
  effectiveRowByPage,
  MAX_CONTENT_SET_NAME_LENGTH,
  MAX_CONTENT_SET_ROWS,
} from "../src/partials/integration-messenger"

const set = (name: string): ContentSet => ({
  name,
  params: { "body.1": name },
  isDefault: false,
})

const copy = (
  inboxId: string,
  name: string,
  language: string,
  setNames: string[] | null,
): ContentSetCandidate => ({
  inboxId,
  templateId: `${inboxId}-${name}-${language}`,
  name,
  language,
  contentSets: setNames ? setNames.map(set) : null,
})

const row = (
  templateName: string,
  language: string,
  setName: string,
): ContentSetRow => ({ templateName, language, setName })

describe("contentSetRowSchema", () => {
  test("trims and normalizes every field, so composed and decomposed Unicode match", () => {
    const parsed = contentSetRowSchema.parse({
      templateName: " promo ",
      language: " vi ",
      setName: ` ${"Te\u0302\u0301t"} `,
    })

    expect(parsed).toEqual({
      templateName: "promo",
      language: "vi",
      setName: "T\u1ebft",
    })
  })

  test.each([
    ["an empty template name", { templateName: "" }],
    ["a blank language", { language: "  " }],
    [
      "a set name over the limit",
      { setName: "x".repeat(MAX_CONTENT_SET_NAME_LENGTH + 1) },
    ],
  ])("refuses %s", (_name, patch) => {
    expect(
      contentSetRowSchema.safeParse({
        templateName: "promo",
        language: "vi",
        setName: "Tết",
        ...patch,
      }).success,
    ).toBe(false)
  })

  test("a list has 1 to 20 rows", () => {
    const one = row("promo", "vi", "Tết")

    expect(contentSetRowsSchema.safeParse([]).success).toBe(false)
    expect(contentSetRowsSchema.safeParse([one]).success).toBe(true)
    expect(
      contentSetRowsSchema.safeParse(new Array(MAX_CONTENT_SET_ROWS).fill(one))
        .success,
    ).toBe(true)
    expect(
      contentSetRowsSchema.safeParse(
        new Array(MAX_CONTENT_SET_ROWS + 1).fill(one),
      ).success,
    ).toBe(false)
  })
})

describe("effectiveRowByPage", () => {
  test("a row covers the Pages that have its template holding its set", () => {
    const effective = effectiveRowByPage(
      [row("promo", "vi", "Tết")],
      [
        copy("1", "promo", "vi", ["Tết"]),
        copy("2", "promo", "vi", ["Trung thu"]),
        copy("3", "promo", "vi", null),
        copy("4", "promo", "en_US", ["Tết"]),
        copy("5", "other", "vi", ["Tết"]),
      ],
    )

    expect([...effective.keys()]).toEqual(["1"])
    expect(effective.get("1")?.candidate.templateId).toBe("1-promo-vi")
  })

  test("the set name is matched without regard to case or Unicode form", () => {
    const effective = effectiveRowByPage(
      [row("promo", "vi", "TẾT")],
      [copy("1", "promo", "vi", ["Te\u0302\u0301t"])],
    )

    expect(effective.has("1")).toBe(true)
  })

  test("the last row that covers a Page decides it", () => {
    const rows = [
      row("promo", "vi", "Tết"),
      row("sale", "vi", "Tết"),
      row("promo", "vi", "Trung thu"),
    ]
    const candidates = [
      copy("1", "promo", "vi", ["Tết", "Trung thu"]),
      copy("1", "sale", "vi", ["Tết"]),
      copy("2", "promo", "vi", ["Tết"]),
    ]

    const effective = effectiveRowByPage(rows, candidates)

    expect(effective.get("1")).toMatchObject({
      index: 2,
      candidate: { templateId: "1-promo-vi" },
    })
    expect(effective.get("2")).toMatchObject({ index: 0 })
  })

  test("removing the later row falls back to the earlier one", () => {
    const rows = [row("promo", "vi", "Tết"), row("sale", "vi", "Tết")]
    const candidates = [
      copy("1", "promo", "vi", ["Tết"]),
      copy("1", "sale", "vi", ["Tết"]),
    ]

    expect(effectiveRowByPage(rows, candidates).get("1")?.index).toBe(1)
    expect(
      effectiveRowByPage(rows.slice(0, 1), candidates).get("1"),
    ).toMatchObject({ index: 0, candidate: { templateId: "1-promo-vi" } })
  })

  test("no rows or no candidates cover nothing", () => {
    expect(
      effectiveRowByPage([], [copy("1", "promo", "vi", ["Tết"])]).size,
    ).toBe(0)
    expect(effectiveRowByPage([row("promo", "vi", "Tết")], []).size).toBe(0)
  })
})
