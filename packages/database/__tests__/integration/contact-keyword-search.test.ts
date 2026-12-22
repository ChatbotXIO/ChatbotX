// @vitest-environment node

/**
 * Real-SQL semantics of the contact keyword search (`buildSmartKeywordWhere`,
 * through `buildContactListWhere`, the one where of the Contacts list and the
 * contacts export): accent- and case-insensitive names, phones compared by
 * their digits, literal LIKE wildcards, the email-and-phone permission, tenant
 * isolation, and the `Contact_name_phone_trgm_idx` index being the plan the
 * emitted SQL gets.
 *
 * Needs a database migrated with `20261211120400_contact_keyword_search`
 * (`unaccent`, `contact_search_fold`, the index). Skipped unless `DATABASE_URL`
 * points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/database exec dotenv -e ../../.env -- vitest run --dir __tests__/integration contact-keyword-search`.
 */

import { eq, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  contactNamesMatch,
  contactPhoneMatches,
  contactSearchWords,
} from "../../src/contact-search-expressions"
import {
  applyContactFilter,
  buildSmartKeywordWhere,
} from "../../src/queries/contact-filter"
import { phoneSearchNeedle } from "../../src/queries/contact-filter/phone-search-needle"
import { relations } from "../../src/relations"
import { relationsFilterToSQL } from "../../src/relations-filter"
import { buildContactListWhere } from "../../src/repositories/contact/list-where"
// biome-ignore lint/performance/noNamespaceImport: mirrors the database client schema registration
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

type Seed = {
  first?: string | null
  last?: string | null
  display?: string | null
  phone?: string | null
  email?: string | null
  assignedToMember?: boolean
}

// NFD spellings are written with explicit combining marks on purpose.
const NFD_NGUYEN = "Nguyễn"
const NFD_ELOISE = "Élöise"

const SEEDS: Record<string, Seed> = {
  // names
  nfc: { first: "Nguyễn", last: "Văn Dũng" },
  nfd: { first: NFD_NGUYEN, last: "Thanh" },
  ascii: { first: "Nguyen", last: "An" },
  upper: { first: "NGUYỄN", last: "ĐẶNG" },
  dbar: { first: "Đứng", last: "Dung" },
  eloise: { first: "Éloïse", last: "Straße" },
  eloiseNfd: { first: NFD_ELOISE, last: "Martin" },
  // a full name as the channel gave it: first/last are its parts, in another order
  facebook: { first: "Bence", last: "Nagy", display: "Nagy Laszlo Bence" },
  displayOnly: { display: "Lê Văn Đạt" },
  // literal wildcards
  percent: { first: "100% Fan" },
  fullPercent: { first: "100％ Wide" },
  underscore: { first: "a_b" },
  anyB: { first: "axb" },
  backslash: { first: "back\\slash" },
  // null / empty names
  nullNames: { first: null, last: null, phone: "+84900000000" },
  emptyNames: { first: "", last: "", phone: "0900000001" },
  // phones, stored in every shape
  pIntlSpaced: { first: "Pa", phone: "+84 325 973 705" },
  pIntlBare: { first: "Pb", phone: "84325973706" },
  pNational: { first: "Pc", phone: "0325973707" },
  pDotted: { first: "Pd", phone: "+84.325.973.708" },
  pOther: { first: "Pe", phone: "+49 151 1234 5678" },
  pEmail: { first: "Pf", email: "zed.pf@example.test", phone: null },
  // six words spread over both names, and a name made of phone digits
  sixWords: { first: "alpha bravo charlie", last: "delta echo foxtrot" },
  shopName: { first: "Shop 032 597 3705" },
  // channel identities: a WhatsApp id is a phone number, a Telegram id is not
  waId: { first: "Wa Person" },
  tgNumeric: { first: "Tg Person" },
  smtpId: { first: "Mail Person", email: "sender@example.test" },
  // assigned scope
  mine: { first: "Mine Match", assignedToMember: true },
  notMine: { first: "Other Match" },
}

describe.skipIf(!databaseUrl)("contact keyword search (real SQL)", () => {
  let client: Client
  let workspaceId: string
  let foreignWorkspaceId: string
  let userId: string
  let memberUserId: string
  const idByName = new Map<string, string>()
  const nameById = new Map<string, string>()

  const database = () => drizzle({ client, relations, schema })

  const matching = async (
    keyword: string,
    options: {
      includeEmailAndPhone?: boolean
      contactFilter?: Parameters<
        typeof buildContactListWhere
      >[0]["contactFilter"]
      restrictToAssignedUserId?: string
    } = {},
  ): Promise<string[]> => {
    const rows = await database().query.contactModel.findMany({
      columns: { id: true },
      where: buildContactListWhere({
        workspaceId,
        keyword,
        includeEmailAndPhone: options.includeEmailAndPhone ?? true,
        contactFilter: options.contactFilter,
        restrictToAssignedUserId: options.restrictToAssignedUserId,
      }) as never,
    })
    return rows.map((row) => nameById.get(row.id) ?? `?${row.id}`).sort()
  }

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
    const db = database()
    const suffix = `${Date.now()}-${Math.random()}`
    const makeWorkspace = async (label: string) => {
      const [user] = await db
        .insert(schema.userModel)
        .values({ email: `keyword-search-${label}-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      const [workspace] = await db
        .insert(schema.workspaceModel)
        .values({ name: `keyword-search-${label}-${suffix}`, ownerId: user.id })
        .returning({ id: schema.workspaceModel.id })
      return { userId: user.id, workspaceId: workspace.id }
    }
    const own = await makeWorkspace("own")
    const foreign = await makeWorkspace("foreign")
    workspaceId = own.workspaceId
    foreignWorkspaceId = foreign.workspaceId
    userId = own.userId
    memberUserId = foreign.userId

    for (const [name, seed] of Object.entries(SEEDS)) {
      const [contact] = await db
        .insert(schema.contactModel)
        .values({
          workspaceId,
          firstName: seed.first ?? null,
          lastName: seed.last ?? null,
          displayName: seed.display ?? null,
          phoneNumber: seed.phone ?? null,
          email: seed.email ?? null,
        })
        .returning({ id: schema.contactModel.id })
      idByName.set(name, contact.id)
      nameById.set(contact.id, name)
      await db.insert(schema.conversationModel).values({
        workspaceId,
        contactId: contact.id,
        assignedUserId: seed.assignedToMember ? memberUserId : null,
      })
    }
    // A channel identity in each workspace; the foreign one must stay invisible.
    const link = async (
      inWorkspaceId: string,
      contactId: string,
      sourceId: string,
      channel = "telegram",
    ) => {
      const [inbox] = await db
        .insert(schema.inboxModel)
        .values({
          channel,
          name: `keyword-search-inbox-${sourceId}`,
          sourceId: `inbox-${sourceId}-${suffix}`,
          workspaceId: inWorkspaceId,
        })
        .returning({ id: schema.inboxModel.id })
      await db.insert(schema.contactInboxModel).values({
        channel,
        contactId,
        inboxId: inbox.id,
        originalContactId: contactId,
        source: channel,
        sourceId,
      })
    }
    await link(workspaceId, idByName.get("mine") ?? "", "own-source-1")
    await link(
      workspaceId,
      idByName.get("waId") ?? "",
      "84900555123",
      "whatsapp",
    )
    await link(workspaceId, idByName.get("tgNumeric") ?? "", "777000111")
    await link(
      workspaceId,
      idByName.get("smtpId") ?? "",
      "sender@example.test",
      "smtp",
    )
    // The same people in another workspace must never show up.
    for (const seed of Object.values(SEEDS)) {
      const [foreignContact] = await db
        .insert(schema.contactModel)
        .values({
          workspaceId: foreignWorkspaceId,
          firstName: seed.first ?? null,
          lastName: seed.last ?? null,
          phoneNumber: seed.phone ?? null,
          email: seed.email ?? null,
        })
        .returning({ id: schema.contactModel.id })
      if (seed.assignedToMember) {
        await link(foreignWorkspaceId, foreignContact.id, "foreign-source-1")
      }
    }
  })

  afterAll(async () => {
    if (!client) {
      return
    }
    const db = database()
    for (const id of [workspaceId, foreignWorkspaceId]) {
      if (id) {
        await db
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, id))
      }
    }
    for (const id of [userId, memberUserId]) {
      if (id) {
        await db.delete(schema.userModel).where(eq(schema.userModel.id, id))
      }
    }
    await client.end()
  })

  describe("names", () => {
    test("nguyen finds Nguyễn in NFC, NFD, upper case and the ASCII spelling", async () => {
      expect(await matching("nguyen")).toEqual(["ascii", "nfc", "nfd", "upper"])
      expect(await matching("NGUYEN")).toEqual(["ascii", "nfc", "nfd", "upper"])
    })

    test("an accented keyword finds the plain spelling too (both directions)", async () => {
      expect(await matching("Nguyễn")).toEqual(["ascii", "nfc", "nfd", "upper"])
      expect(await matching(NFD_NGUYEN)).toEqual([
        "ascii",
        "nfc",
        "nfd",
        "upper",
      ])
    })

    test("dang and dung fold Đ / đ / ặ / ứ / ũ", async () => {
      expect(await matching("dang")).toEqual(["upper"])
      expect(await matching("dung")).toEqual(["dbar", "nfc"])
    })

    test("eloise finds composed and decomposed spellings; ß is ss", async () => {
      expect(await matching("eloise")).toEqual(["eloise", "eloiseNfd"])
      expect(await matching("strasse")).toEqual(["eloise"])
    })

    test("every word must match, in any order, across first and last name", async () => {
      expect(await matching("van nguyen")).toEqual(["nfc"])
      expect(await matching("nguyen zed")).toEqual([])
    })

    test("the full name as the channel gave it is searched, middle word included", async () => {
      // "Laszlo" is in neither the first name "Bence" nor the last name "Nagy"
      expect(await matching("laszlo")).toEqual(["facebook"])
      expect(await matching("laszlo bence")).toEqual(["facebook"])
      expect(await matching("bence nagy laszlo")).toEqual(["facebook"])
      expect(await matching("dat le")).toEqual(["displayOnly"])
      expect(await matching("laszlo zed")).toEqual([])
    })

    test("null and empty names never match, and never break the search", async () => {
      expect(await matching("zzzz")).toEqual([])
      expect(await matching("Nguyen")).not.toContain("nullNames")
      expect(await matching("Nguyen")).not.toContain("emptyNames")
    })

    test("more than six words: the seventh is ignored", async () => {
      const six = "alpha bravo charlie delta echo foxtrot"
      expect(await matching(six)).toEqual(["sixWords"])
      // the seventh word matches nobody, and is not used
      expect(await matching(`${six} zzz`)).toEqual(["sixWords"])
      // repeated words count once
      expect(await matching("van nguyen dung nguyen van dung")).toEqual(["nfc"])
    })

    test("a lone combining accent matches nothing instead of every contact", async () => {
      expect(await matching("́")).toEqual([])
    })
  })

  describe("LIKE wildcards are literal, full-width forms included", () => {
    test("% is literal", async () => {
      // The fold maps the full-width % of "fullPercent" to ASCII, so the literal
      // percent sign finds both; "axb"-style wildcard matches must not appear.
      expect(await matching("100%")).toEqual(["fullPercent", "percent"])
      expect(await matching("1000%")).toEqual([])
    })

    test("a full-width % is literal too, not a wildcard", async () => {
      // NFKC and the fold map it to ASCII; it must still match only itself
      // as a literal percent sign, not as "anything".
      expect(await matching("100％")).toEqual(["fullPercent", "percent"])
      expect(await matching("％")).toEqual(["fullPercent", "percent"])
    })

    test("_ is not a single-character wildcard", async () => {
      expect(await matching("a_b")).toEqual(["underscore"])
      expect(await matching("a＿b")).toEqual(["underscore"])
    })

    test("a backslash is literal", async () => {
      expect(await matching("back\\slash")).toEqual(["backslash"])
      expect(await matching("back＼slash")).toEqual(["backslash"])
    })
  })

  describe("phones are compared by their digits", () => {
    const storedShapes = ["pIntlSpaced", "pIntlBare", "pNational", "pDotted"]

    test.each([
      ["+84325973705", ["pIntlSpaced"]],
      ["84325973706", ["pIntlBare"]],
      ["0325973707", ["pNational"]],
      ["0084325973708", ["pDotted"]],
      ["032 597 3705", ["pIntlSpaced"]],
      ["0325.973.708", ["pDotted"]],
      ["+84 325 973 706", ["pIntlBare"]],
    ])("keyword %s", async (keyword, expected) => {
      expect(await matching(keyword)).toEqual(expected)
    })

    test("a national keyword finds every stored shape of the same number tail", async () => {
      // the shared tail 325973 + the last digit differ per contact on purpose
      expect(await matching("325973")).toEqual([...storedShapes].sort())
    })

    test("a partial keyword finds the number across stored separators", async () => {
      expect(await matching("5973705")).toEqual(["pIntlSpaced"])
      expect(await matching("973 705")).toEqual(["pIntlSpaced"])
    })

    test("a partial international keyword drops the calling code", async () => {
      expect(await matching("+84 32597")).toEqual([...storedShapes].sort())
    })

    test("another country resolves by its own national number", async () => {
      expect(await matching("+49 151 1234 5678")).toEqual(["pOther"])
      expect(await matching("015112345678")).toEqual(["pOther"])
    })

    test("full-width digits are searched as digits", async () => {
      expect(await matching("０３２５９７３７０７")).toEqual(["pNational"])
    })

    test("a phone-like keyword searches phone only, never a name", async () => {
      // "shopName" is named with these very digits and has no phone
      expect(await matching("032 597 3705")).toEqual(["pIntlSpaced"])
      expect(await matching("100-000 0000")).toEqual([])
    })
  })

  describe("permission", () => {
    test("without email and phone access a phone never matches", async () => {
      expect(
        await matching("+84325973705", { includeEmailAndPhone: false }),
      ).toEqual([])
      expect(
        await matching("0325973707", { includeEmailAndPhone: false }),
      ).toEqual([])
    })

    test("without email and phone access an email never matches", async () => {
      expect(
        await matching("zed.pf@example.test", { includeEmailAndPhone: false }),
      ).toEqual([])
      expect(await matching("zed.pf@example.test")).toEqual(["pEmail"])
    })

    test("a hidden keyword is still a filter, never an unfiltered list", async () => {
      const everyone = Object.keys(SEEDS).length
      const result = await matching("+84 999 888 777", {
        includeEmailAndPhone: false,
      })

      expect(result.length).toBeLessThan(everyone)
      expect(result).toEqual([])
    })
  })

  describe("export selection (keyword + saved filter + assigned scope)", () => {
    test("an OR contact filter does not overwrite the keyword", async () => {
      const result = await matching("match", {
        contactFilter: {
          operator: "or",
          conditions: [
            { field: "fullName", operator: "contains", value: "Other" },
          ],
        },
      })

      expect(result).toEqual(["notMine"])
    })

    test("the assigned-only scope narrows the keyword result", async () => {
      expect(await matching("match")).toEqual(["mine", "notMine"])
      expect(
        await matching("match", { restrictToAssignedUserId: memberUserId }),
      ).toEqual(["mine"])
    })
  })

  describe("tenant isolation", () => {
    test("the same data in another workspace never appears", async () => {
      const rows = await database().query.contactModel.findMany({
        columns: { workspaceId: true },
        where: buildContactListWhere({
          workspaceId,
          keyword: "nguyen",
          includeEmailAndPhone: true,
        }) as never,
      })

      expect(rows.length).toBeGreaterThan(0)
      expect(new Set(rows.map((row) => row.workspaceId))).toEqual(
        new Set([workspaceId]),
      )
    })
  })

  describe("index", () => {
    // Eligibility of the keyword predicates alone: on a tiny fixture the
    // planner always prefers a scan, and the workspace id has its own index, so
    // the plan of the full list says nothing. With sequential scans off, the
    // plan must be a bitmap over Contact_name_phone_trgm_idx or the predicate is not
    // indexable at all. The production-shape plan is a release item.
    const planOf = async (
      predicate: Record<string, unknown>,
    ): Promise<string> => {
      const where = relationsFilterToSQL(
        schema.contactModel,
        predicate as never,
      )
      if (!where) {
        throw new Error("Expected the keyword to render a predicate")
      }
      let text = ""
      await database().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL enable_seqscan = off`)
        const result = await tx.execute(
          sql`EXPLAIN (COSTS OFF) SELECT "id" FROM "Contact" WHERE ${where}`,
        )
        text = result.rows
          .map((row) => String(Object.values(row)[0]))
          .join("\n")
      })
      return text
    }

    test("the name predicate is answered from Contact_name_phone_trgm_idx", async () => {
      const plan = await planOf({
        RAW: (table: Record<string, never>) =>
          contactNamesMatch(
            table.firstName,
            table.lastName,
            table.displayName,
            contactSearchWords("nguyen"),
          ),
      })

      expect(plan).toContain("Contact_name_phone_trgm_idx")
    })

    test("the phone predicate is answered from Contact_name_phone_trgm_idx", async () => {
      const plan = await planOf({
        RAW: (table: Record<string, never>) =>
          contactPhoneMatches(
            table.phoneNumber,
            phoneSearchNeedle("+84 325 973 705"),
          ),
      })

      expect(plan).toContain("Contact_name_phone_trgm_idx")
    })

    // The source-id arm once turned the whole OR into a per-row filter: a
    // correlated EXISTS next to the name arms cannot be a BitmapOr.
    test.each([
      ["a name keyword", "nguyen"],
      ["a digits-only keyword", "0325973705"],
    ])("%s with its source-id arm is still index-driven", async (_label, keyword) => {
      const plan = await planOf(
        buildSmartKeywordWhere(keyword, {
          workspaceId,
          includeEmailAndPhone: true,
        }),
      )

      expect(plan).toContain("Contact_name_phone_trgm_idx")
      expect(plan).toContain("BitmapOr")
    })
  })

  describe("trigram indexes on Contact", () => {
    const savedPhoneFilter = (value: string) =>
      applyContactFilter(
        {
          operator: "and",
          conditions: [{ field: "phone", operator: "contains", value }],
        },
        workspaceId,
      )

    test("a saved phone filter keeps its raw-column semantics and results", async () => {
      // raw text, not digits: "+84.325" only matches the dotted stored value
      const rows = await database().query.contactModel.findMany({
        columns: { id: true },
        where: { workspaceId, ...savedPhoneFilter("+84.325") } as never,
      })

      expect(rows.map((row) => nameById.get(row.id))).toEqual(["pDotted"])
    })

    test("a saved phone filter is answered from the raw phone index", async () => {
      const where = relationsFilterToSQL(
        schema.contactModel,
        savedPhoneFilter("+84 325") as never,
      )
      if (!where) {
        throw new Error("Expected the filter to render a predicate")
      }
      let plan = ""
      await database().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL enable_seqscan = off`)
        const result = await tx.execute(
          sql`EXPLAIN (COSTS OFF) SELECT "id" FROM "Contact" WHERE ${where}`,
        )
        plan = result.rows
          .map((row) => String(Object.values(row)[0]))
          .join("\n")
      })

      expect(plan).toContain("Contact_phoneNumber_trgm_idx")
    })

    // Fails until the migration that drops the two raw name indexes is applied.
    test("the raw first and last name trigram indexes are gone", async () => {
      const result = await client.query(
        `SELECT indexname FROM pg_indexes WHERE tablename = 'Contact' AND indexname IN ('Contact_firstName_trgm_idx', 'Contact_lastName_trgm_idx')`,
      )

      expect(result.rows).toEqual([])
    })

    test("the search index and the raw phone and email indexes remain", async () => {
      const result = await client.query(
        `SELECT indexname FROM pg_indexes WHERE tablename = 'Contact' AND indexname LIKE '%trgm%' ORDER BY indexname`,
      )

      expect(result.rows.map((row) => row.indexname)).toEqual([
        "Contact_email_trgm_idx",
        "Contact_name_phone_trgm_idx",
        "Contact_phoneNumber_trgm_idx",
      ])
    })
  })

  describe("source id", () => {
    test("matches exactly, never another workspace's contact", async () => {
      expect(await matching("own-source-1")).toEqual(["mine"])
      expect(await matching("own-source")).toEqual([])
      expect(await matching("foreign-source-1")).toEqual([])
    })

    const restricted = { includeEmailAndPhone: false }

    test("a phone-number identifier (WhatsApp) is found with the permission, not without", async () => {
      expect(await matching("84900555123")).toEqual(["waId"])
      expect(await matching("84900555123", restricted)).toEqual([])
    })

    // Without the permission an "@" keyword falls back to names plus the exact
    // identifier: an smtp id IS the address, so it must not match there.
    test("an email-address identifier (smtp) never confirms an address without the permission", async () => {
      expect(await matching("sender@example.test")).toEqual(["smtpId"])
      expect(await matching("sender@example.test", restricted)).toEqual([])
    })

    test("a non-phone identifier is found with and without the permission, even when numeric", async () => {
      expect(await matching("777000111")).toEqual(["tgNumeric"])
      expect(await matching("777000111", restricted)).toEqual(["tgNumeric"])
      expect(await matching("own-source-1", restricted)).toEqual(["mine"])
    })
  })
})
