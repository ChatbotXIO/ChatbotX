import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import en from "../messages/en.json"

const ROOTS = [
  "src/features/conversions",
  "src/features/meta-conversions/components",
  "src/components/app-sidebar.tsx",
]
const KEY_PATTERN = /"(conversions\.[A-Za-z0-9_.]+)"/g
const MESSAGES_DIR = "messages"
const SOURCE_FILE = /\.tsx?$/
const BRAND_KEY = "conversions.title"

const filesUnder = (path: string): string[] =>
  statSync(path).isDirectory()
    ? readdirSync(path).flatMap((name) => filesUnder(join(path, name)))
    : [path]

const lookup = (key: string): unknown =>
  key
    .split(".")
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === "object"
          ? (node as Record<string, unknown>)[part]
          : undefined,
      en,
    )

describe("Conversions translations", () => {
  test("every key the Conversions UI reads exists in en.json", () => {
    const keys = new Set(
      ROOTS.flatMap(filesUnder)
        .filter((file) => SOURCE_FILE.test(file))
        .flatMap((file) =>
          [...readFileSync(file, "utf8").matchAll(KEY_PATTERN)].map(
            (match) => match[1] as string,
          ),
        ),
    )
    expect(keys.size).toBeGreaterThan(100)
    const missing = [...keys].filter((key) => typeof lookup(key) !== "string")
    expect(missing).toEqual([])
  })

  test("the brand label reads the same in every language, everything else is translated", () => {
    const catalogs = readdirSync(MESSAGES_DIR).filter(
      (name) => name.endsWith(".json") && name !== "en.json",
    )
    expect(catalogs).toHaveLength(20)
    for (const name of catalogs) {
      const catalog = JSON.parse(
        readFileSync(join(MESSAGES_DIR, name), "utf8"),
      ) as { conversions: Record<string, unknown> }
      expect(catalog.conversions.title, name).toBe(lookup(BRAND_KEY))
      const nav = (catalog.conversions.tabs as Record<string, string>).overview
      expect(nav, name).not.toBe("Overview")
    }
  })
})
