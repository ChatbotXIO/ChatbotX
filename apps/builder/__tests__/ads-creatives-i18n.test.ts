import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"

const MESSAGES_DIR = join(import.meta.dirname, "../messages")
const SOURCES = [
  "src/features/ads/components/ads-creative-card.tsx",
  "src/features/ads/components/ads-creatives-filters.tsx",
  "src/features/ads/components/ads-creatives-view.tsx",
  "src/features/ads/lib/ads-creatives.ts",
].map((file) => readFileSync(join(import.meta.dirname, "..", file), "utf8"))

type Messages = { [key: string]: string | Messages }

const load = (locale: string): Messages =>
  JSON.parse(readFileSync(join(MESSAGES_DIR, `${locale}.json`), "utf8"))

const entriesOf = (tree: Messages, prefix: string): [string, string][] =>
  Object.entries(tree).flatMap(([key, value]): [string, string][] =>
    typeof value === "string"
      ? [[`${prefix}.${key}`, value]]
      : entriesOf(value, `${prefix}.${key}`),
  )

const flatten = (tree: Messages, prefix: string): Record<string, string> =>
  Object.fromEntries(entriesOf(tree, prefix))

const creativesOf = (locale: string) => {
  const ads = load(locale).ads as Messages
  return flatten(ads.creatives as Messages, "ads.creatives")
}

const argumentsOf = (message: string): string[] =>
  [...new Set([...message.matchAll(/\{(\w+)\s*[,}]/g)].map((m) => m[1] ?? ""))]
    .filter((name) => name !== "one" && name !== "other")
    .sort()

const locales = readdirSync(MESSAGES_DIR)
  .filter((file) => file.endsWith(".json"))
  .map((file) => file.replace(".json", ""))
const english = creativesOf("en")

describe("ads.creatives messages", () => {
  test("there are 21 locales, each with the same keys as English", () => {
    expect(locales).toHaveLength(21)
    for (const locale of locales) {
      expect(Object.keys(creativesOf(locale)).sort(), locale).toEqual(
        Object.keys(english).sort(),
      )
    }
  })

  test("every message keeps English's arguments and plural branches", () => {
    for (const locale of locales) {
      const messages = creativesOf(locale)
      for (const [key, value] of Object.entries(english)) {
        const translated = messages[key] ?? ""
        expect(argumentsOf(translated), `${locale} ${key}`).toEqual(
          argumentsOf(value),
        )
        if (value.includes(", plural,")) {
          expect(translated, `${locale} ${key}`).toContain("one {")
          expect(translated, `${locale} ${key}`).toContain("other {")
        }
        expect(translated.trim(), `${locale} ${key}`).not.toBe("")
      }
    }
  })

  test("a translation is not English copied over, apart from names and terms", () => {
    const sameAsEnglish = new Set([
      "ads.creatives.format.video",
      "ads.creatives.format.carousel",
      "ads.creatives.format.dynamic",
      "ads.creatives.sort.linkCtr",
      "ads.creatives.state.off",
      "ads.creatives.state.on",
    ])
    const vietnamese = creativesOf("vi")
    for (const [key, value] of Object.entries(english)) {
      if (!sameAsEnglish.has(key)) {
        expect(vietnamese[key], key).not.toBe(value)
      }
    }
  })

  test("Vietnamese calls a creative a 'mẫu quảng cáo', like the rest of Ads", () => {
    expect(creativesOf("vi")["ads.creatives.card.imageAlt"]).toBe(
      "Mẫu quảng cáo",
    )
    expect(creativesOf("vi")["ads.creatives.fatigue.wearingOut"]).toBe(
      "Đang giảm hiệu quả",
    )
  })

  test("the announced-page text of Creatives is gone: the page is built", () => {
    for (const locale of locales) {
      expect((load(locale).ads as Messages).soon, locale).not.toHaveProperty(
        "creatives",
      )
    }
  })

  test("every key the page uses exists, and every key in English is used", () => {
    const used = new Set(
      SOURCES.flatMap((source) =>
        [...source.matchAll(/"(ads\.creatives\.[\w.]+)"/g)].map((m) => m[1]),
      ),
    )
    expect([...used].filter((key) => !(key && key in english))).toEqual([])
    expect(Object.keys(english).filter((key) => !used.has(key))).toEqual([])
  })
})
