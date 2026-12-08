import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { describe, expect, test } from "vitest"

/**
 * Source-wide architecture guards over one scan of the repository.
 *
 * 1. Terminal status writes: only the terminal-transition service ends a row.
 * 2. Contact phone/email writers: the inventory of every write of `Contact.email` / `Contact.phoneNumber` and
 * what each is. Only a customer's or a member's value is a
 * `contactInfoProvided` occurrence, and only through the one write core
 * (`writeContactInfo`); everything else must not reach it. A new writer of the
 * contact row fails here until it is classified.
 */
const repoRoot = join(import.meta.dirname, "..", "..", "..")
const roots = ["apps", "packages", "integrations"]
const typescriptFile = /\.(ts|tsx)$/
const contactRowWriter = /\b(update|insert)\(contactModel\)/
const occurrenceRecorderCall = /\.recordContactInfoOccurrences\(/
const writeCoreUse = /writeContactInfo|recordContactInfoOccurrences/
const skippedDirectories = new Set([
  "node_modules",
  "dist",
  ".next",
  ".turbo",
  "__tests__",
  "drizzle",
])

function* sourceFiles(directory: string): Generator<string> {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry)
    if (skippedDirectories.has(entry)) {
      continue
    }
    if (statSync(path).isDirectory()) {
      yield* sourceFiles(path)
    } else if (typescriptFile.test(entry) && !entry.endsWith(".test.ts")) {
      yield path
    }
  }
}

const sources = roots
  .flatMap((root) => [...sourceFiles(join(repoRoot, root))])
  .map((file) => ({
    path: relative(repoRoot, file),
    text: readFileSync(file, "utf8"),
  }))

const filesContaining = (pattern: RegExp): string[] =>
  sources
    .filter(({ text }) => pattern.test(text))
    .map(({ path }) => path)
    .sort()

const callersOf = (needle: string): string[] =>
  sources
    .filter(({ text }) => text.includes(needle))
    .map(({ path }) => path)
    .sort()

const textOf = (path: string): string =>
  sources.find((source) => source.path === path)?.text ?? ""

/** Qualifying writers reach the write core; every other writer must stay away from it. */
const WRITERS = {
  "packages/business/src/contact/service.ts": "core",
  "packages/business/src/contact/update-from-message.ts": "core",
  "packages/business/src/contact/insert-imported-batch.ts": "imported",
  "packages/business/src/coexist-import/service.ts": "imported",
  "packages/business/src/integration-webchat/service.ts": "initialCreation",
  "apps/worker/src/integration/handlers/received-message.ts": "initialCreation",
  "packages/database/src/repositories/contact/repository.ts": "imported",
} as const satisfies Record<string, "core" | "imported" | "initialCreation">

describe("contact phone/email writers", () => {
  test("the writers of the contact row are exactly the classified ones", () => {
    expect(filesContaining(contactRowWriter)).toEqual(
      Object.keys(WRITERS).sort(),
    )
  })

  test("only the write core records occurrences, and the core is its only caller", () => {
    expect(filesContaining(occurrenceRecorderCall)).toEqual([
      "packages/business/src/contact/write-contact-info.ts",
    ])
  })

  test.each(
    Object.entries(WRITERS).filter(([, kind]) => kind === "core"),
  )("%s writes through the core", (path) => {
    expect(textOf(path)).toContain("writeContactInfo(")
  })

  test.each(
    Object.entries(WRITERS).filter(([, kind]) => kind !== "core"),
  )("%s (an import, a sync or a first insert) never records an occurrence", (path) => {
    expect(textOf(path)).not.toMatch(writeCoreUse)
  })

  test("a phone adopted from the channel provider is not a customer's value", () => {
    const service = textOf("packages/business/src/contact/service.ts")
    const adopt = service.slice(
      service.indexOf("async adoptPhoneNumberIfSafeInTransaction"),
      service.indexOf("async finalizePhoneNumberAdoption"),
    )
    expect(adopt).not.toContain("writeContactInfo")
  })
})

/** Every caller passes the provenance the inventory gives it; a new caller cannot omit it (the type requires it). */
const CALLERS: [path: string, call: RegExp, provenance: string][] = [
  [
    "packages/business/src/contact/update-from-message.ts",
    /writeContactInfo\(\{[\s\S]*?provenance: "customerProvided"/,
    "customerProvided",
  ],
  [
    "apps/worker/src/integration/handlers/lead-ads/index.ts",
    /setRichSystemFieldByKey\(\{[\s\S]*?provenance: "customerProvided"/,
    "customerProvided",
  ],
  [
    "packages/business/src/questionnaire/submission-service.ts",
    /setRichSystemFieldByKey\(\{[\s\S]*?provenance: "customerProvided"/,
    "customerProvided",
  ],
  [
    "apps/worker/src/integration/handlers/rich-response/action-executor.ts",
    /setRichSystemFieldByKey\(\{[\s\S]*?provenance: "customerProvided"/,
    "customerProvided",
  ],
  [
    "packages/business/src/inbound-webhook/apply-mapped-fields.ts",
    /applyRichSystemFields\(\{[\s\S]*?provenance: "customerProvided"/,
    "customerProvided",
  ],
  [
    "apps/worker/src/integration/handlers/received-message.ts",
    /updateWithInfo\([\s\S]*?"providerSynced"/,
    "providerSynced",
  ],
  [
    "packages/business/src/system-field/service.ts",
    /updateWithInfo\([\s\S]*?"erased"/,
    "erased",
  ],
  [
    "packages/business/src/contact/service.ts",
    /unsetRichSystemFieldByKey[\s\S]*?updateWithInfo\([\s\S]*?"erased"/,
    "erased",
  ],
  [
    "packages/business/src/contact/service.ts",
    /upsertByIdentifier[\s\S]*?updateWithInfo\([\s\S]*?"operatorEntered"/,
    "operatorEntered",
  ],
  [
    "apps/builder/src/features/contacts/actions/update-contact-field.action.ts",
    /updateFieldsAndCustomFields\([\s\S]*?"operatorEntered"/,
    "operatorEntered",
  ],
  [
    "apps/builder/src/features/contacts/api/public/crud.ts",
    /updateFieldsAndCustomFields\([\s\S]*?"operatorEntered"/,
    "operatorEntered",
  ],
]

describe("callers of the write core pass the provenance of the inventory", () => {
  test.each(CALLERS)("%s -> %s", (path, call) => {
    expect(textOf(path)).toMatch(call)
  })
})

describe("terminal status writes", () => {
  test("only the Meta CAPI terminal-transition service ends a MetaCapiEvent", () => {
    expect(callersOf("metaCapiEventRepository.finishSending")).toEqual([
      "packages/business/src/conversions/terminal-transition.ts",
    ])
  })

  test("only the Auto send terminal-transition service ends an AdsConversionEvent", () => {
    expect(callersOf("adsConversionEventRepository.updateCapiStatus")).toEqual([
      "packages/business/src/conversions/terminal-transition.ts",
    ])
  })
})
