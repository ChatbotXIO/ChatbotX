import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { describe, expect, test } from "vitest"

const SRC = join(import.meta.dirname, "..", "src")
const BUSINESS_SRC = join(import.meta.dirname, "..", "..", "business", "src")

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      return sourceFiles(path)
    }
    return path.endsWith(".ts") ? [path] : []
  })

const usersOf = (needle: string): string[] =>
  [...sourceFiles(SRC), ...sourceFiles(BUSINESS_SRC)]
    .filter((file) => readFileSync(file, "utf8").includes(needle))
    .map((file) => relative(join(import.meta.dirname, "..", ".."), file))
    .sort()

// A pending click is a work item of the repair job. Reports, conversions,
// filters and the contact panel read `ContactReferralEvent`, never this table.
describe("PendingAdClick isolation", () => {
  test("only its schema, relations and repository touch the table", () => {
    expect(usersOf("pendingAdClickModel")).toEqual([
      "database/src/relations/pending-ad-click.ts",
      "database/src/repositories/pending-ad-click/repository.ts",
      "database/src/schema/pending-ad-click.ts",
      "database/src/types.ts",
    ])
  })

  test("only the touch log and the repair service use its repository", () => {
    expect(usersOf("pendingAdClickRepository")).toEqual([
      "business/src/contact-referral-event/service.ts",
      "business/src/pending-ad-click/service.ts",
      "database/src/repositories/pending-ad-click/repository.ts",
    ])
  })
})
