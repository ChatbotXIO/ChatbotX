import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"

const COMPONENTS_DIR = join(
  import.meta.dirname,
  "../src/features/social-posts-ai/components",
)
const HARD_CODED_COLOR =
  /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/

const SOURCE_FILE = /\.tsx?$/

const tsxFiles = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => SOURCE_FILE.test(name))
    .map((name) => join(dir, name))

describe("social-posts-ai components", () => {
  test("use color tokens only, never a hard-coded color value", () => {
    const offenders = tsxFiles(COMPONENTS_DIR).filter((file) =>
      HARD_CODED_COLOR.test(readFileSync(file, "utf8")),
    )
    expect(offenders).toEqual([])
  })
})
