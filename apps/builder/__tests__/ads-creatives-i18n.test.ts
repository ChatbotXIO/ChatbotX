import { readFileSync } from "node:fs"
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

const english = creativesOf("en")

describe("ads.creatives messages", () => {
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
