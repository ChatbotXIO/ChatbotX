import type { KeywordCondition } from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import { rankMatchingRules } from "../src/keyword-match"

const rule = (
  id: string,
  values: string[],
  operator: KeywordCondition["operator"] = "contains",
) => ({
  id,
  type: "inbound" as const,
  keywords: values,
  conditions: [{ operator, values }],
})

// Oldest first, as the rules are loaded.
const phone = rule("phone", [], "containsPhone")
const overview = rule("overview", ["tư vấn", "muốn học", "tiếng trung", "học"])
const price = rule("price", ["báo giá", "học phí"])
const schedule = rule("schedule", ["ghi danh", "lịch học"])
const rules = [phone, overview, price, schedule]

const rank = (text: string, candidates = rules) =>
  rankMatchingRules(candidates, { text, attachmentFileTypes: [] }).map(
    ({ id }) => id,
  )

describe("rankMatchingRules", () => {
  test.each([
    ["lịch học", ["schedule", "overview"]],
    ["LICH HOC", ["schedule", "overview"]],
    ["cho mình xin lịch học", ["schedule", "overview"]],
    ["lịch học tiếng trung", ["schedule", "overview"]],
    ["tiếng trung lịch học", ["overview", "schedule"]],
    ["báo giá tiếng trung", ["price", "overview"]],
    ["muốn học", ["overview"]],
    ["xin chào", []],
  ])("puts the keyword said first in front for %s", (text, expected) => {
    expect(rank(text)).toEqual(expected)
  })

  test("prefers the fuller phrase when both start at the same word", () => {
    expect(rank("học phí")).toEqual(["price", "overview"])
  })

  test("keeps the oldest rule first for the same keyword", () => {
    const older = rule("older", ["lịch học"])
    const newer = rule("newer", ["lịch học"], "is")

    expect(rank("lịch học", [older, newer])).toEqual(["older", "newer"])
  })

  test("places an endsWith keyword at the end of the message", () => {
    const ending = rule("ending", ["học"], "endsWith")

    expect(
      rank("học ở đâu, muốn đi học", [ending, rule("where", ["ở đâu"])]),
    ).toEqual(["where", "ending"])
  })

  test("does not move rules that match without a keyword", () => {
    const regex = rule("regex", ["h.c"], "matchesRegex")

    expect(
      rank("lịch học 0901234567", [phone, overview, regex, schedule]),
    ).toEqual(["phone", "schedule", "regex", "overview"])
  })

  test("places a whole-word keyword where the word is, not inside another", () => {
    const cat = rule("cat", ["cat"], "containsWholeWord")
    const dog = rule("dog", ["dog"])
    const greeting = rule("greeting", ["hello world"], "containsWholeWord")

    expect(rank("scatter dog cat", [cat, dog])).toEqual(["dog", "cat"])
    expect(rank("dog hello-world", [greeting, dog])).toEqual([
      "dog",
      "greeting",
    ])
  })

  test("follows reading order in Arabic", () => {
    const lessons = rule("lessons", ["الدروس", "اللغة الصينية"])
    const timetable = rule("timetable", ["جدول الدروس"])

    expect(rank("جدول الدروس اللغة الصينية", [lessons, timetable])).toEqual([
      "timetable",
      "lessons",
    ])
    expect(rank("اللغة الصينية جدول الدروس", [lessons, timetable])).toEqual([
      "lessons",
      "timetable",
    ])
  })
})
