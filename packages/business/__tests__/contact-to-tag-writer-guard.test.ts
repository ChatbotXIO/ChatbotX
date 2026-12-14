// @vitest-environment node

/**
 * Every direct writer of `ContactToTag` must advance `Contact.tagsChangedAt`
 * in the same transaction (`markContactTagsChanged`): the inbox "updated"
 * filter reads that column, so a tag write without the stamp is invisible to
 * it. This guard inventories every file that inserts into or deletes from the
 * table (the Drizzle model or raw SQL) and pins, per file, how many write
 * sites and how many stamp calls it has. A new writer, a removed stamp or an
 * added write site fails here and must be handled on purpose: route the write
 * through an existing writer, or stamp it and update the inventory.
 *
 * Writers that are NOT in the inventory because they reach the table only
 * through one of these (the tag service, the contact repository, the tag
 * channel repository) are covered transitively; the cascade delete of a hard
 * deleted tag is covered by the `sync-tag` delete job, which first unlinks
 * every contact page by page through `deleteContactTagsForContacts`.
 */

import { readdirSync, readFileSync } from "node:fs"
import { extname, join, relative, resolve } from "node:path"
import { describe, expect, test } from "vitest"

const REPO_ROOT = resolve(import.meta.dirname, "../../..")
const SCAN_ROOTS = ["packages", "apps", "integrations", "scripts"]
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".js", ".mjs"])
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  ".next",
  ".turbo",
  "coverage",
  "drizzle",
  "__tests__",
])

// `db.insert(contactsToTagsModel)`, also qualified (`schema.contactsToTagsModel`).
const MODEL_WRITE =
  /\.(?:insert|delete|update)\(\s*(?:\w+\.)?contactsToTagsModel\s*\)/g
// Raw SQL interpolating the model: sql`DELETE FROM ${contactsToTagsModel} ...`.
const MODEL_RAW_WRITE =
  /(?:INSERT\s+INTO|DELETE\s+FROM|UPDATE)\s+\$\{\s*(?:\w+\.)?contactsToTagsModel\s*\}/gi
// An aliased import would hide the model from every pattern above.
const MODEL_ALIAS = /contactsToTagsModel\s+as\s+\w+/
const RAW_SQL_WRITE =
  /(?:INSERT\s+INTO|DELETE\s+FROM|UPDATE)\s+"?ContactToTag(?![A-Za-z])/gi
const STAMP_CALL = /\bmarkContactTagsChanged\(/g
const TEST_FILE = /\.(?:test|spec)\./
// A raw `SET "tagsChangedAt" =` or an object value; the column definition
// (`timestamp(`) and the resource omission (`true`) are not writes.
const TAGS_CHANGED_AT_WRITE =
  /"tagsChangedAt"\s*=|tagsChangedAt:[ \t]*(?![ \t]|timestamp\(|true)/

type Inventory = Record<string, { writes: number; stamps: number }>

/** Where `ContactToTag` is written, and how each file stamps its writes. */
const WRITERS: Inventory = {
  // Replace (insert + delete, one stamp), named / bulk attach through the
  // shared `insertContactTagLinks`, named detach, single and all detach,
  // unscoped detach, trigger detach, the inbox-label link and the hard delete
  // of a soft-deleted tag (unlinks and stamps what the delete job left).
  "packages/business/src/tag/service.ts": { writes: 9, stamps: 8 },
  // CSV import of contacts with a tag: the contacts are inserted already
  // stamped (`tagsChangedAt` in the contact INSERT), so no stamp call.
  "packages/business/src/contact/insert-imported-batch.ts": {
    writes: 1,
    stamps: 0,
  },
  // Contact sync (`linkTags`).
  "packages/database/src/repositories/contact/repository.ts": {
    writes: 1,
    stamps: 1,
  },
  // Channel-label sync link and the `sync-tag` delete unlink.
  "packages/database/src/repositories/tag-channel/repository.ts": {
    writes: 2,
    stamps: 2,
  },
}

const count = (source: string, pattern: RegExp): number =>
  source.match(pattern)?.length ?? 0

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return SKIPPED_DIRECTORIES.has(entry.name)
        ? []
        : sourceFiles(join(directory, entry.name))
    }
    const isSource =
      SOURCE_EXTENSIONS.has(extname(entry.name)) && !TEST_FILE.test(entry.name)
    return isSource ? [join(directory, entry.name)] : []
  })

const scanWriters = (): Inventory => {
  const found: Inventory = {}
  for (const root of SCAN_ROOTS) {
    for (const file of sourceFiles(join(REPO_ROOT, root))) {
      const source = readFileSync(file, "utf8")
      const writes =
        count(source, MODEL_WRITE) +
        count(source, MODEL_RAW_WRITE) +
        count(source, RAW_SQL_WRITE)
      if (writes > 0) {
        found[relative(REPO_ROOT, file)] = {
          writes,
          stamps: count(source, STAMP_CALL),
        }
      }
    }
  }
  return found
}

describe("ContactToTag writer guard", () => {
  test("only the inventoried files write to ContactToTag, each with its stamps", () => {
    expect(scanWriters()).toEqual(WRITERS)
  })

  test("nothing imports the model under another name", () => {
    const aliased = SCAN_ROOTS.flatMap((root) =>
      sourceFiles(join(REPO_ROOT, root)).filter((file) =>
        MODEL_ALIAS.test(readFileSync(file, "utf8")),
      ),
    ).map((file) => relative(REPO_ROOT, file))

    expect(aliased).toEqual([])
  })

  test("only the stamp helper and the CSV import insert write tagsChangedAt", () => {
    const writersOfColumn = SCAN_ROOTS.flatMap((root) =>
      sourceFiles(join(REPO_ROOT, root)).filter((file) =>
        TAGS_CHANGED_AT_WRITE.test(readFileSync(file, "utf8")),
      ),
    ).map((file) => relative(REPO_ROOT, file))

    expect(writersOfColumn.sort()).toEqual([
      "packages/business/src/contact/insert-imported-batch.ts",
      "packages/database/src/repositories/contact/tags-changed.ts",
    ])
  })
})
