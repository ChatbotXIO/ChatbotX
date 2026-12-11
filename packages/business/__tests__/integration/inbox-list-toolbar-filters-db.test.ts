// @vitest-environment node

/**
 * The inbox list inputs that had no real-database test: the legacy `tags`
 * statuses (`unread`, `followUp`, `blocked`, `slaBreaching`, `slaBreached`),
 * `channel`, `keyword`, `botCategory` / `botEnabled` and the advanced
 * `contactFilter` ("Filter by"), through the one entry point both the public
 * and private lists use (`listInboxPage`) and the realtime membership read.
 *
 * Time is frozen at `NOW` (only `Date` is faked) so the SLA boundary rows can
 * sit exactly on it. Every expectation is derived by hand from the seed table
 * below and the predicates in
 * `packages/database/src/repositories/conversation/inbox-list.ts` and
 * `packages/database/src/queries/contact-filter/`.
 *
 * Seed table (open = not archived; hidden = archived or blocked contact, so
 * not in the default list). A row without a stated attribute is a direct chat
 * on the telegram inbox, read (`agentLastReadAt = lastActivityAt`), not
 * followed, no SLA, bot on, contact without name / phone / email / tags.
 *
 *   un1  never read, has activity            -> unread
 *   un2  never read, no activity             -> not unread
 *   un3  read one minute before the activity -> unread
 *   un4  read at the activity                -> not unread
 *   un5  read after the activity             -> not unread
 *   un6  read, no activity                   -> not unread
 *   un7  comment thread, unread, order marked
 *   un8  comment thread, unread
 *   un9  unread, archived (hidden)
 *   un10 unread, blocked contact (hidden)
 *   fu1 followed | fu2 plain | fu3 followed + archived (hidden)
 *   fu4 followed + unread | fu5 followed + blocked contact (hidden)
 *   fu6 followed comment thread
 *   bl1 blocked contact | bl2 blocked + archived (hidden)
 *   s1 due -60m, breaching -120m, unread    -> breached
 *   s2 due +60m, breaching -30m             -> breaching
 *   s3 due +60m, breaching +30m, unread     -> neither (not yet breaching)
 *   s4 no SLA                               -> neither
 *   s5 due == now, breaching -10m, unread   -> breached (due <= now)
 *   s6 due now+1s, breaching == now, unread -> breaching (breaching <= now)
 *   s7 breaching -30m, no due               -> neither (needs due > now)
 *   s8 due -60m, no breaching               -> breached
 *   ch1 messenger only, unread | ch2 instagram only
 *   ch3 messenger + instagram  | ch4 telegram only
 *   b1 bot on | b2 off manual, unread | b3 off flow, resume lapsed (2026-01-01)
 *   b4 off flow, resume in the future | b5 off, no reason
 *   b6 comment thread, bot off
 *   k1 Nguyen / Van An, +84900000111, ada@example.test, tags t1 t2, unread,
 *      inbox source id psid-k1-777
 *   k2 Nguyen / Thi, thi@example.test, tag t1
 *   k3 Eloise (accented) Martin, +33123456789, unread
 *   k4 "100% Fan", phone "" email "", tag t2
 *   k5 "1000 Fan", phone stored with spaces "+84 900 000 222"
 *   k6 blocked contact (hidden), +84900000333, bob@example.test, tag t1
 *   k7 comment thread, Zed, +84900000444, tag t1
 *   k8 Nguyen, archived (hidden), +84900000555
 *   s9 breached + archived (hidden) | s10 breaching + archived (hidden)
 *   chc comment thread of a messenger-only contact
 *   fc1 plain DM, fc2 followed comment thread of the SAME contact
 *   b7 bot off + archived (hidden)
 *   kd no name, inbox source id "84900000666" (a digit string)
 *   ke no name / email, inbox source id "ref@meta-777" (an "@" string)
 *   kl Lee / "55512" | kg Gus, email gus90210@gus.test
 *   km phone "+99999999999999999999" (longer than a bigint id)
 *   kh "84-900 Trading" | kx1 "a_b Co" | kx2 "axb Co"
 *   kc "alpha bravo charlie" / "delta echo foxtrot"
 *   kp first name "(028) 3822-1234 Shop", no phone
 *   ch1, ch2, k1, k7 (and xk in workspace B) clicked ad AD (7001)
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business test:db:parallel __tests__/integration/inbox-list-toolbar-filters-db.test.ts`.
 */

import { db, inArray } from "@chatbotx.io/database/client"
import {
  type ConversationBotPauseReason,
  INBOX_MEMBERSHIP_MAX_IDS,
} from "@chatbotx.io/database/partials"
import type { InboxListCursor } from "@chatbotx.io/database/repositories"
import { contactActivityRepository } from "@chatbotx.io/database/repositories/contact-activity"
import {
  contactActivityModel,
  contactInboxModel,
  contactModel,
  contactsToTagsModel,
  conversationModel,
  inboxModel,
  tagModel,
  userModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import { conversationMemberScope } from "../../src/conversation/member-scope"

const { listInboxMembership, listInboxPage } = await import(
  "../../src/conversation/inbox-list"
)
type InboxListRequestFilters = Parameters<typeof listInboxPage>[0]["filters"]

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

const NOW = new Date("2026-12-11T12:00:00.000Z")
const minutes = (offset: number): Date =>
  new Date(NOW.getTime() + offset * 60_000)

/**
 * `isBotPausedSql` compares `botResumeAt` with the database's own `NOW()`,
 * which the faked `Date` does not move: these are far from any real clock.
 */
const LAPSED = new Date("2026-01-01T00:00:00.000Z")
const PENDING = new Date("2099-01-01T00:00:00.000Z")

/**
 * Whether `a` may come right before `b`: `desc` = newest first, a null last;
 * `asc` = oldest first. Equal keys fall back to `idInOrder`.
 */
const compareKey = (
  a: Date | null,
  b: Date | null,
  direction: "asc" | "desc",
  idInOrder: boolean,
): boolean => {
  if (a === null || b === null) {
    return b === null && (a === null ? idInOrder : direction === "desc")
  }
  if (a.getTime() === b.getTime()) {
    return idInOrder
  }
  return direction === "desc" ? a > b : a < b
}

type Channel = "tg" | "msg" | "ig" | "wa"
const CHANNEL_OF: Record<
  Channel,
  "telegram" | "messenger" | "instagram" | "whatsapp"
> = {
  wa: "whatsapp",
  tg: "telegram",
  msg: "messenger",
  ig: "instagram",
}

type RowSeed = {
  first?: string
  last?: string
  email?: string
  phone?: string
  blocked?: boolean
  tags?: ("t1" | "t2")[]
  inboxes?: Channel[]
  inboxSourceId?: string
  /** A comment thread of the contact (a `sourceId` that is not `email:`). */
  comment?: boolean
  /** `undefined` = a distinct default; `null` = no activity at all. */
  activity?: Date | null
  /** `"activity"` (default) = read at the last activity; `null` = never read. */
  read?: Date | "activity" | null
  followed?: boolean
  due?: Date
  breaching?: Date
  archived?: boolean
  bot?: {
    enabled: boolean
    reason?: ConversationBotPauseReason
    resumeAt?: Date
  }
  assigned?: "u1"
  orderMarked?: boolean
  /** Reuse the contact of an earlier row (its DM and threads). */
  contactOf?: string
  /** The contact has an `adClicked` activity for `AD`. */
  adTouch?: boolean
}

const AD = "7001"

const ROWS: Record<string, RowSeed> = {
  un1: { read: null },
  un2: { activity: null, read: null },
  un3: { activity: minutes(-1000), read: minutes(-1001) },
  un4: { activity: minutes(-1000) },
  un5: { activity: minutes(-1000), read: minutes(-990) },
  un6: { activity: null, read: minutes(-5000) },
  un7: { comment: true, read: null, orderMarked: true, assigned: "u1" },
  un8: { comment: true, read: null },
  un9: { read: null, archived: true },
  un10: { read: null, blocked: true },

  fu1: { followed: true, assigned: "u1" },
  fu2: {},
  fu3: { followed: true, archived: true },
  fu4: { followed: true, read: null },
  fu5: { followed: true, blocked: true },
  fu6: { followed: true, comment: true },

  bl1: { blocked: true },
  bl2: { blocked: true, archived: true },

  s1: { due: minutes(-60), breaching: minutes(-120), read: null },
  s2: { due: minutes(60), breaching: minutes(-30) },
  s3: { due: minutes(60), breaching: minutes(30), read: null },
  s4: {},
  s5: { due: NOW, breaching: minutes(-10), read: null },
  s6: {
    due: new Date(NOW.getTime() + 1000),
    breaching: NOW,
    read: null,
  },
  s7: { breaching: minutes(-30) },
  s8: { due: minutes(-60) },
  s9: { due: minutes(-60), archived: true },
  s10: { due: minutes(60), breaching: minutes(-30), archived: true },

  ch1: { inboxes: ["msg"], read: null, assigned: "u1", adTouch: true },
  ch2: { inboxes: ["ig"], adTouch: true },
  ch3: { inboxes: ["msg", "ig"] },
  ch4: { inboxes: ["tg"] },
  chc: { inboxes: ["msg"], comment: true },

  fc1: {},
  fc2: { contactOf: "fc1", comment: true, followed: true },

  b1: { bot: { enabled: true } },
  b2: {
    bot: { enabled: false, reason: "manual" },
    read: null,
    assigned: "u1",
  },
  b3: {
    bot: { enabled: false, reason: "flow", resumeAt: LAPSED },
  },
  b4: {
    bot: { enabled: false, reason: "flow", resumeAt: PENDING },
  },
  b5: { bot: { enabled: false } },
  b6: { comment: true, bot: { enabled: false, reason: "manual" } },
  b7: { bot: { enabled: false, reason: "manual" }, archived: true },

  k1: {
    first: "Nguyen",
    last: "Van An",
    phone: "+84900000111",
    email: "ada@example.test",
    tags: ["t1", "t2"],
    inboxSourceId: "psid-k1-777",
    read: null,
    assigned: "u1",
    adTouch: true,
  },
  k2: {
    first: "Nguyen",
    last: "Thi",
    email: "thi@example.test",
    tags: ["t1"],
  },
  k3: { first: "Éloïse", last: "Martin", phone: "+33123456789", read: null },
  k4: { first: "100% Fan", phone: "", email: "", tags: ["t2"] },
  k5: { first: "1000 Fan", phone: "+84 900 000 222" },
  k6: {
    blocked: true,
    phone: "+84900000333",
    email: "bob@example.test",
    tags: ["t1"],
  },
  k7: {
    first: "Zed",
    comment: true,
    phone: "+84900000444",
    tags: ["t1"],
    adTouch: true,
  },
  k8: { first: "Nguyen", phone: "+84900000555", archived: true },
  kd: { inboxSourceId: "84900000666" },
  // a WhatsApp contact: its id IS a phone number
  kw: { inboxes: ["wa"], inboxSourceId: "84900000777" },
  ke: { inboxSourceId: "ref@meta-777" },
  kl: { first: "Lee", last: "55512" },
  kg: { first: "Gus", email: "gus90210@gus.test" },
  km: { phone: "+99999999999999999999" },
  kh: { first: "84-900 Trading" },
  kx1: { first: "a_b Co" },
  kx2: { first: "axb Co" },
  kc: { first: "alpha bravo charlie", last: "delta echo foxtrot" },
  kp: { first: "(028) 3822-1234 Shop" },
}

const ALL = Object.keys(ROWS)
const ARCHIVED = ALL.filter((name) => ROWS[name].archived)
const BLOCKED = ALL.filter((name) => ROWS[name].blocked)
const HIDDEN = [...new Set([...ARCHIVED, ...BLOCKED])]
const without = (names: readonly string[], drop: readonly string[]) =>
  names.filter((name) => !drop.includes(name))
/** The default list: open conversations of contacts that are not blocked. */
const DEFAULT_LIST = without(ALL, HIDDEN).sort()

/** The same attribute on look-alike rows of the second workspace. */
const OTHER_WORKSPACE_ROWS: Record<string, RowSeed> = {
  xu: { read: null },
  xf: { followed: true },
  xbl: { blocked: true },
  xs: { due: minutes(-60), breaching: minutes(-120) },
  xs2: { due: minutes(60), breaching: minutes(-30) },
  xm: { inboxes: ["msg"] },
  xk: {
    first: "Nguyen",
    phone: "+84900000111",
    tags: ["t1"],
    adTouch: true,
  },
  xb: { bot: { enabled: false, reason: "manual" } },
  // a channel identity that exists only in this workspace
  xsrc: { inboxSourceId: "other-ws-source-1" },
}

describe.skipIf(!realDatabaseUrl())(
  "inbox toolbar filters on real rows",
  () => {
    const workspaceIds: string[] = []
    const userIds: string[] = []
    let wsA: string
    let wsB: string
    const ref = { u1: "", tag: { t1: "", t2: "" }, tagB: "" }
    const idByName = new Map<string, string>()
    const nameById = new Map<string, string>()
    const contactIdByName = new Map<string, string>()

    const newUser = async (label: string): Promise<string> => {
      const [user] = await db
        .insert(userModel)
        .values({
          email: `ilt-${label}-${Date.now()}-${Math.random()}@example.test`,
        })
        .returning({ id: userModel.id })
      userIds.push(user.id)
      return user.id
    }

    const newWorkspace = async (
      ownerId: string,
    ): Promise<{ id: string; inbox: Record<Channel, string> }> => {
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name: "ilt", ownerId })
        .returning({ id: workspaceModel.id })
      workspaceIds.push(workspace.id)
      await db.insert(workspaceMemberModel).values({
        id: createId(),
        workspaceId: workspace.id,
        userId: ownerId,
        role: "owner",
      })
      const inbox = async (channel: Channel) => {
        const [row] = await db
          .insert(inboxModel)
          .values({
            workspaceId: workspace.id,
            name: channel,
            channel: CHANNEL_OF[channel],
            sourceId: `ilt-${channel}-${workspace.id}`,
          })
          .returning({ id: inboxModel.id })
        return row.id
      }
      return {
        id: workspace.id,
        inbox: {
          tg: await inbox("tg"),
          msg: await inbox("msg"),
          ig: await inbox("ig"),
          wa: await inbox("wa"),
        },
      }
    }

    const seedRows = async (
      workspaceId: string,
      inbox: Record<Channel, string>,
      tag: Record<"t1" | "t2", string>,
      rows: Record<string, RowSeed>,
    ): Promise<void> => {
      let index = 0
      for (const [name, seed] of Object.entries(rows)) {
        index += 1
        const sharedContactId = seed.contactOf
          ? contactIdByName.get(seed.contactOf)
          : undefined
        const contact =
          sharedContactId === undefined
            ? (
                await db
                  .insert(contactModel)
                  .values({
                    workspaceId,
                    firstName: seed.first ?? null,
                    lastName: seed.last ?? null,
                    phoneNumber: seed.phone ?? null,
                    email: seed.email ?? null,
                    blockedAt: seed.blocked ? minutes(-10_000) : null,
                  })
                  .returning({ id: contactModel.id })
              )[0]
            : { id: sharedContactId }
        contactIdByName.set(name, contact.id)
        if (seed.adTouch) {
          await contactActivityRepository.upsertActivities(
            {
              workspaceId,
              records: [
                {
                  activityType: "adClicked",
                  contactId: contact.id,
                  occurredAt: minutes(-100),
                  parentReferenceId: "0",
                  referenceId: AD,
                  referenceType: "ad",
                },
              ],
            },
            db,
          )
        }
        for (const key of sharedContactId ? [] : (seed.inboxes ?? ["tg"])) {
          await db.insert(contactInboxModel).values({
            contactId: contact.id,
            originalContactId: contact.id,
            inboxId: inbox[key],
            channel: CHANNEL_OF[key],
            source: CHANNEL_OF[key],
            sourceId: seed.inboxSourceId ?? `ilt-${name}-${key}-${contact.id}`,
          })
        }
        if (!sharedContactId && seed.tags?.length) {
          await db.insert(contactsToTagsModel).values(
            seed.tags.map((key) => ({
              contactId: contact.id,
              tagId: tag[key],
            })),
          )
        }
        const activity =
          seed.activity === undefined ? minutes(-3000 + index) : seed.activity
        const read =
          seed.read === undefined || seed.read === "activity"
            ? activity
            : seed.read
        const [conversation] = await db
          .insert(conversationModel)
          .values({
            workspaceId,
            contactId: contact.id,
            sourceId: seed.comment ? `ext-ilt-${name}` : null,
            lastActivityAt: activity,
            contactRepliedAt: activity,
            agentLastReadAt: read,
            followed: seed.followed ?? false,
            responseDueAt: seed.due ?? null,
            responseSlaBreachingAt: seed.breaching ?? null,
            archivedAt: seed.archived ? minutes(-5) : null,
            botEnabled: seed.bot?.enabled ?? true,
            botPauseReason: seed.bot?.reason ?? null,
            botResumeAt: seed.bot?.resumeAt ?? null,
            orderMarkedAt: seed.orderMarked ? minutes(-6) : null,
            assignedUserId: seed.assigned ? ref.u1 : null,
          })
          .returning({ id: conversationModel.id })
        idByName.set(name, conversation.id)
        nameById.set(conversation.id, name)
      }
    }

    beforeAll(async () => {
      // Only `Date` is faked: timers and I/O stay real.
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(NOW)

      const ownerA = await newUser("a")
      const ownerB = await newUser("b")
      ref.u1 = ownerA
      const a = await newWorkspace(ownerA)
      const b = await newWorkspace(ownerB)
      wsA = a.id
      wsB = b.id
      const tags = await db
        .insert(tagModel)
        .values([
          { workspaceId: wsA, name: "t1" },
          { workspaceId: wsA, name: "t2" },
          { workspaceId: wsB, name: "t1" },
          { workspaceId: wsB, name: "t2" },
        ])
        .returning({
          id: tagModel.id,
          name: tagModel.name,
          workspaceId: tagModel.workspaceId,
        })
      const tagOf = (workspaceId: string, name: string) =>
        tags.find((t) => t.workspaceId === workspaceId && t.name === name)
          ?.id ?? ""
      ref.tag = { t1: tagOf(wsA, "t1"), t2: tagOf(wsA, "t2") }
      ref.tagB = tagOf(wsB, "t1")

      await seedRows(wsA, a.inbox, ref.tag, ROWS)
      await seedRows(
        wsB,
        b.inbox,
        { t1: ref.tagB, t2: tagOf(wsB, "t2") },
        OTHER_WORKSPACE_ROWS,
      )
    })

    afterAll(async () => {
      vi.useRealTimers()
      // The activity table has no foreign keys: its rows go explicitly.
      if (workspaceIds.length > 0) {
        await db
          .delete(contactActivityModel)
          .where(inArray(contactActivityModel.workspaceId, workspaceIds))
      }
      if (workspaceIds.length > 0) {
        await db
          .delete(workspaceModel)
          .where(inArray(workspaceModel.id, workspaceIds))
      }
      if (userIds.length > 0) {
        await db.delete(userModel).where(inArray(userModel.id, userIds))
      }
    })

    type RunOptions = {
      cursor?: InboxListCursor | null
      limit?: number
      scopeWhere?: Record<string, unknown>
      includeEmailAndPhone?: boolean
      workspaceId?: string
    }

    const run = async (
      filters: InboxListRequestFilters,
      options: RunOptions = {},
    ) =>
      await listInboxPage({
        workspaceId: options.workspaceId ?? wsA,
        filters,
        cursor: options.cursor ?? null,
        access: {
          includeEmailAndPhone: options.includeEmailAndPhone ?? true,
          scopeWhere: options.scopeWhere,
        },
        limit: options.limit ?? 500,
        with: {},
      })

    /** The seeded conversations a filter returns, as sorted names. */
    const names = async (
      filters: InboxListRequestFilters,
      options: RunOptions = {},
    ): Promise<string[]> =>
      (await run(filters, options)).rows
        .map((row) => nameById.get(row.id) ?? `unknown:${row.id}`)
        .sort()

    type WalkedRow = {
      name: string
      id: string
      lastActivityAt: Date | null
      contactRepliedAt: Date | null
    }

    /** Pages through the whole list `limit` rows at a time, in returned order. */
    const walkRows = async (
      filters: InboxListRequestFilters,
      limit: number,
    ): Promise<WalkedRow[]> => {
      const seen: WalkedRow[] = []
      let cursor: InboxListCursor | null = null
      for (let page = 0; page < 80; page++) {
        const result = await run(filters, { cursor, limit })
        seen.push(
          ...result.rows.map((row) => ({
            name: nameById.get(row.id) ?? row.id,
            id: row.id,
            lastActivityAt: row.lastActivityAt,
            contactRepliedAt: row.contactRepliedAt,
          })),
        )
        if (!result.nextCursor) {
          return seen
        }
        cursor = result.nextCursor
      }
      throw new Error("the cursor never ended")
    }

    const walk = async (
      filters: InboxListRequestFilters,
      limit: number,
    ): Promise<string[]> =>
      (await walkRows(filters, limit)).map((row) => row.name)

    /**
     * The adjacent pairs that break the order: `recentActivity` is newest
     * first with no-activity rows last and ties by id descending;
     * `waitingLongest` is oldest contact message first and ties by id ascending.
     */
    const orderViolations = (
      rows: readonly WalkedRow[],
      order: "recentActivity" | "waitingLongest",
    ): string[][] =>
      rows.flatMap((b, index) => {
        const a = rows[index - 1]
        if (!a) {
          return []
        }
        const idDescends = BigInt(a.id) > BigInt(b.id)
        const ok =
          order === "waitingLongest"
            ? compareKey(
                a.contactRepliedAt,
                b.contactRepliedAt,
                "asc",
                !idDescends,
              )
            : compareKey(a.lastActivityAt, b.lastActivityAt, "desc", idDescends)
        return ok ? [] : [[a.name, b.name]]
      })

    /** The membership read takes at most `INBOX_MEMBERSHIP_MAX_IDS` ids: ask in batches. */
    const memberNames = async (
      filters: InboxListRequestFilters,
      asked: readonly string[] = ALL,
      includeEmailAndPhone = true,
    ): Promise<string[]> => {
      const found: string[] = []
      for (
        let start = 0;
        start < asked.length;
        start += INBOX_MEMBERSHIP_MAX_IDS
      ) {
        const rows = await listInboxMembership({
          workspaceId: wsA,
          filters,
          conversationIds: asked
            .slice(start, start + INBOX_MEMBERSHIP_MAX_IDS)
            .map((name) => idByName.get(name) ?? name),
          access: { includeEmailAndPhone },
        })
        found.push(...rows.map((row) => nameById.get(row.id) ?? row.id))
      }
      return found.sort()
    }

    const group = (
      operator: "and" | "or",
      ...conditions: unknown[]
    ): NonNullable<InboxListRequestFilters["contactFilter"]> => ({
      operator,
      conditions,
    })
    const tagIn = (...ids: string[]) => ({
      field: "tags",
      operator: "in",
      value: ids,
    })
    const info = (operator: "in" | "notIn", ...values: string[]) => ({
      field: "hasContactInfo",
      operator,
      value: values,
    })
    const nameContains = (value: string) => ({
      field: "fullName",
      operator: "contains",
      value,
    })

    describe("unread", () => {
      test("is never read with activity, or read before the last activity", async () => {
        // un2 / un6 have no activity: `lastActivityAt > agentLastReadAt` and
        // `lastActivityAt IS NOT NULL` both fail. un4 read at the activity and
        // un5 read after it are read. k1 / k3, s1, s3, s5, s6, fu4, ch1, b2
        // are unread by their seed.
        expect(await names({ tags: ["unread"] })).toEqual(
          [
            "un1",
            "un3",
            "un7",
            "un8",
            "fu4",
            "s1",
            "s3",
            "s5",
            "s6",
            "ch1",
            "b2",
            "k1",
            "k3",
          ].sort(),
        )
      })

      test("combines with kind", async () => {
        expect(await names({ tags: ["unread"], kind: "comment" })).toEqual([
          "un7",
          "un8",
        ])
        expect(await names({ tags: ["unread"], kind: "direct" })).toEqual(
          without(await names({ tags: ["unread"] }), ["un7", "un8"]),
        )
      })

      test("combines with resolution", async () => {
        expect(await names({ tags: ["unread"], resolution: "closed" })).toEqual(
          ["un9"],
        )
        expect(await names({ tags: ["unread"], resolution: "all" })).toEqual(
          [...(await names({ tags: ["unread"] })), "un9"].sort(),
        )
        // an explicit open list hides the archived unread row and the
        // unread row of the blocked contact
        expect(await names({ tags: ["unread"], resolution: "open" })).toEqual(
          await names({ tags: ["unread"] }),
        )
      })

      test("combines with a marker filter", async () => {
        // orderMarked implies comment threads: un7 is marked, un8 is not.
        expect(await names({ tags: ["unread"], orderMarked: true })).toEqual([
          "un7",
        ])
        expect(await names({ tags: ["unread"], orderMarked: false })).toEqual([
          "un8",
        ])
      })
    })

    describe("followUp", () => {
      test("lists followed open conversations of any kind", async () => {
        expect(await names({ tags: ["followUp"] })).toEqual([
          "fc2",
          "fu1",
          "fu4",
          "fu6",
        ])
      })

      test("combines with kind, resolution and unread", async () => {
        expect(await names({ tags: ["followUp"], kind: "direct" })).toEqual([
          "fu1",
          "fu4",
        ])
        expect(
          await names({ tags: ["followUp"], resolution: "closed" }),
        ).toEqual(["fu3"])
        expect(await names({ tags: ["followUp"], resolution: "all" })).toEqual([
          "fc2",
          "fu1",
          "fu3",
          "fu4",
          "fu6",
        ])
        expect(await names({ tags: ["followUp", "unread"] })).toEqual(["fu4"])
      })

      test("the blocked contact's followed row only shows with the blocked status", async () => {
        expect(await names({ tags: ["followUp", "blocked"] })).toEqual(["fu5"])
      })
    })

    describe("blocked", () => {
      test("the default list hides blocked contacts", async () => {
        // BLOCKED rows (un10, fu5, bl1, bl2, k6) are not among DEFAULT_LIST
        expect(await names({})).toEqual(DEFAULT_LIST)
      })

      test("the blocked status shows only blocked contacts' open conversations", async () => {
        expect(await names({ tags: ["blocked"] })).toEqual(
          without(BLOCKED, ARCHIVED).sort(),
        )
      })

      test("interaction with resolution", async () => {
        expect(
          await names({ tags: ["blocked"], resolution: "closed" }),
        ).toEqual(["bl2"])
        expect(await names({ tags: ["blocked"], resolution: "all" })).toEqual(
          [...BLOCKED].sort(),
        )
        // the legacy archived status is the closed list
        expect(await names({ tags: ["blocked", "archived"] })).toEqual(["bl2"])
      })

      test("combines with unread", async () => {
        expect(await names({ tags: ["blocked", "unread"] })).toEqual(["un10"])
      })
    })

    describe("slaBreached and slaBreaching", () => {
      test("breached is past the deadline, a deadline exactly now included", async () => {
        expect(await names({ tags: ["slaBreached"] })).toEqual([
          "s1",
          "s5",
          "s8",
        ])
      })

      test("breaching is past the breaching instant (inclusive) and not yet overdue", async () => {
        // s7 has a breaching instant but no deadline: not breaching.
        expect(await names({ tags: ["slaBreaching"] })).toEqual(["s2", "s6"])
      })

      test("the two never overlap and rows without an SLA match neither", async () => {
        // s3, s4 and s7 are in neither of the two lists above; asked together, both predicates must hold: nothing satisfies both
        expect(await names({ tags: ["slaBreached", "slaBreaching"] })).toEqual(
          [],
        )
      })

      test("combines with resolution", async () => {
        // s9 and s10 are archived
        expect(
          await names({ tags: ["slaBreached"], resolution: "closed" }),
        ).toEqual(["s9"])
        expect(
          await names({ tags: ["slaBreached"], resolution: "all" }),
        ).toEqual(["s1", "s5", "s8", "s9"])
        expect(
          await names({ tags: ["slaBreaching"], resolution: "closed" }),
        ).toEqual(["s10"])
        expect(
          await names({ tags: ["slaBreaching"], resolution: "all" }),
        ).toEqual(["s10", "s2", "s6"])
      })

      test("combines with unread", async () => {
        expect(await names({ tags: ["slaBreached", "unread"] })).toEqual([
          "s1",
          "s5",
        ])
        expect(await names({ tags: ["slaBreaching", "unread"] })).toEqual([
          "s6",
        ])
      })
    })

    describe("channel", () => {
      test("a channel matches the contacts that have an inbox on it", async () => {
        const onTelegram = without(DEFAULT_LIST, [
          "ch1",
          "ch2",
          "ch3",
          "chc",
          "kw",
        ]).sort()

        // each match is listed once, also ch3 which has both inboxes
        expect(await names({ channel: "messenger" })).toEqual([
          "ch1",
          "ch3",
          "chc",
        ])
        expect(await names({ channel: "instagram" })).toEqual(["ch2", "ch3"])
        expect(await names({ channel: "telegram" })).toEqual(onTelegram)
      })

      test("omnichannel is no restriction", async () => {
        expect(await names({ channel: "omnichannel" })).toEqual(DEFAULT_LIST)
      })

      test("combines with another filter", async () => {
        expect(await names({ channel: "messenger", tags: ["unread"] })).toEqual(
          ["ch1"],
        )
        expect(await names({ channel: "whatsapp" })).toEqual(["kw"])
      })

      test("combines with kind and with a source filter", async () => {
        // chc is the comment thread of a messenger-only contact
        expect(await names({ channel: "messenger", kind: "comment" })).toEqual([
          "chc",
        ])
        expect(await names({ channel: "messenger", kind: "direct" })).toEqual([
          "ch1",
          "ch3",
        ])
        // a source filter reads the contact's direct chat: ch1 and ch2 clicked
        // the ad on messenger and instagram, k1 on telegram (k7 only has a
        // comment thread, which a source filter never matches)
        expect(await names({ channel: "messenger", adIds: [AD] })).toEqual([
          "ch1",
        ])
        expect(await names({ channel: "instagram", adIds: [AD] })).toEqual([
          "ch2",
        ])
        expect(await names({ channel: "telegram", adIds: [AD] })).toEqual([
          "k1",
        ])
      })

      test("combines with the archive state", async () => {
        expect(
          await names({ channel: "messenger", resolution: "closed" }),
        ).toEqual([])
        // archived rows of non-blocked contacts, all on the telegram inbox
        expect(
          await names({ channel: "telegram", resolution: "closed" }),
        ).toEqual(["b7", "fu3", "k8", "s10", "s9", "un9"])
      })
    })

    describe("keyword", () => {
      test("a name matches first or last name, case-insensitively", async () => {
        expect(await names({ keyword: "nguyen" })).toEqual(["k1", "k2"])
        expect(await names({ keyword: "NGUYEN" })).toEqual(["k1", "k2"])
        expect(await names({ keyword: "thi" })).toEqual(["k2"])
      })

      test("several words must each match the first or the last name, in any order", async () => {
        expect(await names({ keyword: "van nguyen" })).toEqual(["k1"])
        expect(await names({ keyword: "Nguyen Van" })).toEqual(["k1"])
        expect(await names({ keyword: "nguyen zed" })).toEqual([])
      })

      test("accents and case are folded, in both directions", async () => {
        expect(await names({ keyword: "Éloïse" })).toEqual(["k3"])
        expect(await names({ keyword: "eloise" })).toEqual(["k3"])
        expect(await names({ keyword: "ELOÏSE" })).toEqual(["k3"])
      })

      test("the like wildcards in the keyword are literal", async () => {
        // an unescaped "100%" would also match k5's "1000 Fan"
        expect(await names({ keyword: "100%" })).toEqual(["k4"])
      })

      test("an email-like keyword matches the email, case-insensitively", async () => {
        expect(await names({ keyword: "ada@example" })).toEqual(["k1"])
        expect(await names({ keyword: "ADA@EXAMPLE.TEST" })).toEqual(["k1"])
        expect(await names({ keyword: "@example.test" })).toEqual(["k1", "k2"])
      })

      test("a phone-like keyword is reduced to its digits before the contains match", async () => {
        expect(await names({ keyword: "+84 (900) 000-111" })).toEqual(["k1"])
        expect(await names({ keyword: "+84900000111" })).toEqual(["k1"])
        // fewer than six digits is not phone-like: it is a name search
        expect(await names({ keyword: "+84 90" })).toEqual([])
      })

      test("a stored phone with separators is found by its digits", async () => {
        // k5 stores "+84 900 000 222": both sides are compared as digits
        expect(await names({ keyword: "+84900000222" })).toEqual(["k5"])
        expect(await names({ keyword: "0900000222" })).toEqual(["k5"])
      })

      test("an NFD spelling and a full-width keyword find the same contacts as the plain ones", async () => {
        // "E" + combining acute + "lo" + "i" + combining diaeresis + "se"
        expect(await names({ keyword: "E\u0301lo\u0308ise" })).toEqual(["k3"])
        // full-width digits of 0900000222
        expect(
          await names({
            keyword:
              "\uFF10\uFF19\uFF10\uFF10\uFF10\uFF10\uFF10\uFF12\uFF12\uFF12",
          }),
        ).toEqual(["k5"])
      })

      test("without the email-and-phone permission a phone keyword never matches the stored phone", async () => {
        expect(
          await names(
            { keyword: "+84900000222" },
            { includeEmailAndPhone: false },
          ),
        ).toEqual([])
        expect(
          await names(
            { keyword: "0900000222" },
            { includeEmailAndPhone: false },
          ),
        ).toEqual([])
      })

      test("the phone branch needs six digits: five digits is a name search instead", async () => {
        // "84-9000" has six digits: 849000, contained in the digits of the
        // phones of k1, k5 and k7 (not in kh's name)
        expect(await names({ keyword: "84-9000" })).toEqual(["k1", "k5", "k7"])
        // "84-900" has five: first / last name search "84-900", only kh
        expect(await names({ keyword: "84-900" })).toEqual(["kh"])
      })

      test("an underscore in the keyword is literal, not a single-character wildcard", async () => {
        expect(await names({ keyword: "a_b" })).toEqual(["kx1"])
      })

      test("at most six distinct words are used, repeated words count once", async () => {
        const kc = "alpha bravo charlie delta echo foxtrot"
        // the seventh word is beyond the cap and ignored
        expect(await names({ keyword: `${kc} zzz` })).toEqual(["kc"])
        // six equal words plus another: deduplicated to two words, the
        // second matches nobody (without dedupe the cap would drop it)
        expect(
          await names({ keyword: "alpha alpha alpha alpha alpha alpha zzz" }),
        ).toEqual([])
        expect(await names({ keyword: "alpha alpha bravo" })).toEqual(["kc"])
      })

      describe("a digit-only keyword, one assertion per alternative of its branch", () => {
        const on = { includeEmailAndPhone: true }
        const off = { includeEmailAndPhone: false }

        test("the contact id, exactly", async () => {
          const k2Id = contactIdByName.get("k2") ?? ""

          expect(await names({ keyword: k2Id }, on)).toEqual(["k2"])
          expect(await names({ keyword: k2Id }, off)).toEqual(["k2"])
        })

        test("the first name", async () => {
          // k5 is "1000 Fan"
          expect(await names({ keyword: "1000" }, on)).toEqual(["k5"])
          expect(await names({ keyword: "1000" }, off)).toEqual(["k5"])
        })

        test("the last name", async () => {
          expect(await names({ keyword: "55512" }, on)).toEqual(["kl"])
          expect(await names({ keyword: "55512" }, off)).toEqual(["kl"])
        })

        test("the phone, only with the permission", async () => {
          expect(await names({ keyword: "84900000111" }, on)).toEqual(["k1"])
          expect(await names({ keyword: "84900000111" }, off)).toEqual([])
        })

        test("the email, only with the permission", async () => {
          expect(await names({ keyword: "90210" }, on)).toEqual(["kg"])
          expect(await names({ keyword: "90210" }, off)).toEqual([])
        })

        test("the channel identifier, with and without the permission", async () => {
          // kd has no name, phone or email: only its source id is "84900000666"
          expect(await names({ keyword: "84900000666" }, on)).toEqual(["kd"])
          expect(await names({ keyword: "84900000666" }, off)).toEqual(["kd"])
        })

        test("a WhatsApp id (a phone number) is found only with the permission", async () => {
          expect(await names({ keyword: "84900000777" }, on)).toEqual(["kw"])
          expect(await names({ keyword: "84900000777" }, off)).toEqual([])
        })

        test("a run longer than a bigint id is never read as an id, and still matches a phone", async () => {
          // km: phone "+99999999999999999999" (20 digits)
          expect(await names({ keyword: "99999999999999999999" }, on)).toEqual([
            "km",
          ])
          expect(await names({ keyword: "99999999999999999999" }, off)).toEqual(
            [],
          )
          expect(await names({ keyword: "12345678901234567890" }, on)).toEqual(
            [],
          )
        })
      })

      test("an exact channel identifier matches the contact", async () => {
        expect(await names({ keyword: "psid-k1-777" })).toEqual(["k1"])
        expect(await names({ keyword: "psid-k1" })).toEqual([])
      })

      describe("an email-like keyword", () => {
        test("looks at the email only, with the permission: a source id with an @ does not match", async () => {
          // ke has an "@" in its inbox source id and no email
          expect(await names({ keyword: "ref@meta-777" })).toEqual([])
        })

        test("without the permission it falls back to names and the exact channel identifier", async () => {
          const off = { includeEmailAndPhone: false }

          expect(await names({ keyword: "ref@meta-777" }, off)).toEqual(["ke"])
          // the email is not searched any more: not the whole list, nothing
          expect(await names({ keyword: "ada@example" }, off)).toEqual([])
        })
      })

      test("without the permission a phone-like keyword falls back to names and identifiers", async () => {
        const off = { includeEmailAndPhone: false }

        expect(await names({ keyword: "+84 (900) 000-111" }, off)).toEqual([])
        // names and the exact identifier still work
        expect(await names({ keyword: "nguyen" }, off)).toEqual(["k1", "k2"])
        expect(await names({ keyword: "psid-k1-777" }, off)).toEqual(["k1"])
      })

      test("a phone-like keyword without the permission matches names, with it only phones", async () => {
        // two words, "(028)" and "3822-1234", each must be inside the first or
        // the last name: kp's first name holds both. With the permission the
        // keyword is normalised to "02838221234" and searched in phones only,
        // and no phone holds it.
        expect(
          await names(
            { keyword: "(028) 3822-1234" },
            { includeEmailAndPhone: false },
          ),
        ).toEqual(["kp"])
        expect(await names({ keyword: "(028) 3822-1234" })).toEqual([])
      })

      test("the realtime membership read applies the same permission fallback", async () => {
        expect(await memberNames({ keyword: "ada@example" })).toEqual(["k1"])
        expect(
          await memberNames({ keyword: "ada@example" }, ALL, false),
        ).toEqual([])
        expect(
          await memberNames({ keyword: "ref@meta-777" }, ALL, false),
        ).toEqual(["ke"])
        expect(
          await memberNames({ keyword: "84900000111" }, ALL, false),
        ).toEqual([])
      })

      test("no match is an empty list, a blank keyword no restriction", async () => {
        expect(await names({ keyword: "zzzz-nobody" })).toEqual([])
        expect(await names({ keyword: "   " })).toEqual(DEFAULT_LIST)
      })

      test("is AND-ed with another filter", async () => {
        expect(await names({ keyword: "nguyen", tags: ["unread"] })).toEqual([
          "k1",
        ])
        expect(await names({ keyword: "nguyen", hasPhone: true })).toEqual([
          "k1",
        ])
        expect(
          await names({ keyword: "nguyen", resolution: "closed" }),
        ).toEqual(["k8"])
        expect(await names({ keyword: "nguyen", hasEmail: true })).toEqual([
          "k1",
          "k2",
        ])
        expect(
          await names({ keyword: "nguyen", hasEmail: true, hasPhone: false }),
        ).toEqual(["k2"])
      })

      test("is AND-ed with the contact filter", async () => {
        expect(
          await names({
            keyword: "nguyen",
            contactFilter: group("and", tagIn(ref.tag.t2)),
          }),
        ).toEqual(["k1"])
        expect(
          await names({
            keyword: "nguyen",
            contactFilter: group("and", nameContains("thi")),
          }),
        ).toEqual(["k2"])
        // the keyword narrows an OR group, it is not part of it
        expect(
          await names({
            keyword: "nguyen",
            contactFilter: group("or", tagIn(ref.tag.t2), info("in", "email")),
          }),
        ).toEqual(["k1", "k2"])
      })
    })

    describe("botCategory and botEnabled", () => {
      const BOT_OFF = ["b2", "b3", "b4", "b5", "b6"]

      test("bot is the enabled column on, human the column off, all no restriction", async () => {
        expect(await names({ botCategory: "human" })).toEqual(BOT_OFF)
        expect(await names({ botCategory: "bot" })).toEqual(
          without(DEFAULT_LIST, BOT_OFF).sort(),
        )
        expect(await names({ botCategory: "all" })).toEqual(DEFAULT_LIST)
      })

      test("an explicit botEnabled wins over the category; null is no restriction", async () => {
        expect(await names({ botEnabled: false })).toEqual(BOT_OFF)
        expect(await names({ botEnabled: true })).toEqual(
          await names({ botCategory: "bot" }),
        )
        expect(await names({ botEnabled: null })).toEqual(DEFAULT_LIST)
        expect(await names({ botCategory: "bot", botEnabled: false })).toEqual(
          BOT_OFF,
        )
      })

      test("botCategory reads the raw column, aiState treats a lapsed pause as handling (separate requests: the API refuses both together)", async () => {
        // b3's pause lapsed: the column is still off, the effective state is on
        const botRows = ["b1", "b2", "b3", "b4", "b5"]
        const ofBots = (listed: string[]) =>
          listed.filter((name) => botRows.includes(name))

        expect(await names({ botCategory: "human" })).toContain("b3")
        expect(await names({ botCategory: "bot" })).not.toContain("b3")
        expect(ofBots(await names({ aiState: "handling" }))).toEqual([
          "b1",
          "b3",
        ])
        // b4's pause is still pending, b2 / b5 are turned off
        expect(ofBots(await names({ aiState: "turnedOff" }))).toEqual([
          "b2",
          "b5",
        ])
        expect(ofBots(await names({ aiState: "handedOver" }))).toEqual(["b4"])
      })

      test("combines with resolution", async () => {
        // b7 is bot-off and archived
        expect(
          await names({ botCategory: "human", resolution: "closed" }),
        ).toEqual(["b7"])
        expect(
          await names({ botCategory: "human", resolution: "all" }),
        ).toEqual([...BOT_OFF, "b7"].sort())
        expect(await names({ botEnabled: true, resolution: "closed" })).toEqual(
          ["fu3", "k8", "s10", "s9", "un9"],
        )
      })

      test("combines with kind and unread", async () => {
        expect(await names({ botCategory: "human", kind: "comment" })).toEqual([
          "b6",
        ])
        expect(await names({ botCategory: "human", tags: ["unread"] })).toEqual(
          ["b2"],
        )
      })
    })

    describe("contactFilter", () => {
      const WITH_PHONE = ["k1", "k3", "k5", "k7", "km"]
      const WITH_EMAIL = ["k1", "k2", "kg"]

      test("a text field condition", async () => {
        expect(
          await names({ contactFilter: group("and", nameContains("nguyen")) }),
        ).toEqual(["k1", "k2"])
      })

      test("a tag condition: any of the tags, or none of them", async () => {
        expect(
          await names({ contactFilter: group("and", tagIn(ref.tag.t1)) }),
        ).toEqual(["k1", "k2", "k7"])
        expect(
          await names({
            contactFilter: group("and", {
              field: "tags",
              operator: "notIn",
              value: [ref.tag.t1],
            }),
          }),
        ).toEqual(without(DEFAULT_LIST, ["k1", "k2", "k7"]).sort())
      })

      test("hasContactInfo in / notIn for phone, email and both", async () => {
        const filtered = async (condition: unknown) =>
          await names({ contactFilter: group("and", condition) })

        expect(await filtered(info("in", "phone"))).toEqual(WITH_PHONE)
        expect(await filtered(info("in", "email"))).toEqual(WITH_EMAIL)
        expect(await filtered(info("in", "phoneAndEmail"))).toEqual(["k1"])
        expect(await filtered(info("notIn", "phone"))).toEqual(
          without(DEFAULT_LIST, WITH_PHONE).sort(),
        )
        expect(await filtered(info("notIn", "email"))).toEqual(
          without(DEFAULT_LIST, WITH_EMAIL).sort(),
        )
        expect(await filtered(info("notIn", "phoneAndEmail"))).toEqual(
          without(DEFAULT_LIST, ["k1"]).sort(),
        )
        expect(
          await filtered({ field: "hasContactInfo", operator: "isEmpty" }),
        ).toEqual(without(DEFAULT_LIST, [...WITH_PHONE, ...WITH_EMAIL]).sort())
      })

      test("an AND group needs every condition, an OR group any", async () => {
        expect(
          await names({
            contactFilter: group(
              "and",
              nameContains("nguyen"),
              tagIn(ref.tag.t2),
            ),
          }),
        ).toEqual(["k1"])
        expect(
          await names({
            contactFilter: group("or", tagIn(ref.tag.t2), info("in", "email")),
          }),
        ).toEqual(["k1", "k2", "k4", "kg"])
      })

      test("a condition on blocked lifts the default restriction and is read literally", async () => {
        const blocked = (value: "true" | "false") => ({
          field: "blocked",
          operator: "eq",
          value,
        })
        const BLOCKED_OPEN = without(BLOCKED, ARCHIVED).sort()

        expect(
          await names({ contactFilter: group("and", blocked("true")) }),
        ).toEqual(BLOCKED_OPEN)
        // read literally: "not blocked" is the default list again
        expect(
          await names({ contactFilter: group("and", blocked("false")) }),
        ).toEqual(DEFAULT_LIST)
        // an OR group is read literally too: blocked contacts or tag t2
        expect(
          await names({
            contactFilter: group("or", blocked("true"), tagIn(ref.tag.t2)),
          }),
        ).toEqual([...BLOCKED_OPEN, "k1", "k4"].sort())
        // the Blocked status and a literal "not blocked" contradict each other
        expect(
          await names({
            tags: ["blocked"],
            contactFilter: group("and", blocked("false")),
          }),
        ).toEqual([])
        expect(
          await names({
            tags: ["blocked"],
            contactFilter: group("and", blocked("true")),
          }),
        ).toEqual(BLOCKED_OPEN)
        // an AND group on blocked + a tag is one blocked tagged contact
        expect(
          await names({
            contactFilter: group("and", blocked("true"), tagIn(ref.tag.t1)),
          }),
        ).toEqual(["k6"])
      })

      test("without the permission, email and phone conditions are pruned", async () => {
        const options = { includeEmailAndPhone: false }
        const emailOnly = group("and", {
          field: "email",
          operator: "eq",
          value: "ada@example.test",
        })

        expect(await names({ contactFilter: emailOnly })).toEqual(["k1"])
        // all conditions pruned: the list equals the unfiltered one
        expect(await names({ contactFilter: emailOnly }, options)).toEqual(
          await names({}, options),
        )
        // the other conditions of the group stay
        expect(
          await names(
            {
              contactFilter: group(
                "and",
                info("in", "phone"),
                nameContains("nguyen"),
              ),
            },
            options,
          ),
        ).toEqual(["k1", "k2"])
        expect(
          await names(
            {
              contactFilter: group(
                "or",
                {
                  field: "phone",
                  operator: "eq",
                  value: "+33123456789",
                },
                tagIn(ref.tag.t2),
              ),
            },
            options,
          ),
        ).toEqual(["k1", "k4"])
      })

      test("composes with resolution", async () => {
        const nguyen = group("and", nameContains("nguyen"))

        expect(
          await names({ contactFilter: nguyen, resolution: "closed" }),
        ).toEqual(["k8"])
        expect(
          await names({ contactFilter: nguyen, resolution: "all" }),
        ).toEqual(["k1", "k2", "k8"])
      })

      describe("fields that need the workspace id", () => {
        const clickedAd = group("and", {
          field: "clickedAd",
          operator: "in",
          value: [AD],
        })

        test("an activity condition narrows the list to the contacts with that activity", async () => {
          // ch1, ch2, k1 and k7 clicked the ad; k7 only has a comment thread
          expect(await names({ contactFilter: clickedAd })).toEqual([
            "ch1",
            "ch2",
            "k1",
            "k7",
          ])
          // the source filter of the same ad reads the direct chat only
          expect(await names({ adIds: [AD] })).toEqual(["ch1", "ch2", "k1"])
        })

        test("a negative activity condition is the complement within the workspace", async () => {
          expect(
            await names({
              contactFilter: group("and", {
                field: "clickedAd",
                operator: "notIn",
                value: [AD],
              }),
            }),
          ).toEqual(without(DEFAULT_LIST, ["ch1", "ch2", "k1", "k7"]).sort())
        })
      })

      test("a contact-level conversation field lists every conversation of the contact, the inbox status only the followed one", async () => {
        const followed = group("and", {
          field: "followUp",
          operator: "eq",
          value: "true",
        })

        // fc1 is an unfollowed DM whose contact also has the followed comment
        // thread fc2: the Filter by builder matches the contact
        expect(await names({ contactFilter: followed })).toEqual([
          "fc1",
          "fc2",
          "fu1",
          "fu4",
          "fu6",
        ])
        // the inbox status matches the conversation itself
        expect(await names({ tags: ["followUp"] })).toEqual([
          "fc2",
          "fu1",
          "fu4",
          "fu6",
        ])
      })

      test("composes with toolbar filters as AND", async () => {
        const orGroup = group("or", tagIn(ref.tag.t2), info("in", "email"))

        expect(await names({ contactFilter: orGroup, hasPhone: true })).toEqual(
          ["k1"],
        )
        expect(
          await names({ contactFilter: orGroup, tags: ["unread"] }),
        ).toEqual(["k1"])
        expect(
          await names({
            contactFilter: group("and", tagIn(ref.tag.t1)),
            kind: "comment",
          }),
        ).toEqual(["k7"])
        expect(
          await names({
            contactFilter: group("and", tagIn(ref.tag.t1)),
            hasPhone: false,
          }),
        ).toEqual(["k2"])
      })
    })

    describe("workspace isolation", () => {
      const FAMILIES: [string, InboxListRequestFilters, string][] = [
        ["unread", { tags: ["unread"] }, "xu"],
        ["followUp", { tags: ["followUp"] }, "xf"],
        ["blocked", { tags: ["blocked"] }, "xbl"],
        ["slaBreached", { tags: ["slaBreached"] }, "xs"],
        ["slaBreaching", { tags: ["slaBreaching"] }, "xs2"],
        ["channel", { channel: "messenger" }, "xm"],
        ["keyword", { keyword: "nguyen" }, "xk"],
        ["keyword (phone)", { keyword: "+84900000111" }, "xk"],
        ["botCategory", { botCategory: "human" }, "xb"],
        [
          "contactFilter (name)",
          { contactFilter: group("and", nameContains("nguyen")) },
          "xk",
        ],
        [
          "contactFilter (activity)",
          {
            contactFilter: group("and", {
              field: "clickedAd",
              operator: "in",
              value: [AD],
            }),
          },
          "xk",
        ],
      ]

      test("a source id that exists only in another workspace matches nothing here", async () => {
        expect(await names({ keyword: "other-ws-source-1" })).toEqual([])
        expect(
          await names({ keyword: "other-ws-source-1" }, { workspaceId: wsB }),
        ).toEqual(["xsrc"])
      })

      test.each(
        FAMILIES,
      )("%s never returns the look-alike rows of another workspace", async (_label, filters, lookAlike) => {
        const own = await names(filters)
        const other = await names(filters, { workspaceId: wsB })

        expect(own.some((name) => name.startsWith("x"))).toBe(false)
        expect(other).toEqual([lookAlike])
      })
    })

    describe("paging and membership", () => {
      const FAMILY_FILTERS: [string, InboxListRequestFilters][] = [
        ["unread", { tags: ["unread"] }],
        ["followUp", { tags: ["followUp"] }],
        ["blocked", { tags: ["blocked"], resolution: "all" }],
        ["slaBreached", { tags: ["slaBreached"] }],
        ["slaBreaching", { tags: ["slaBreaching"] }],
        ["channel", { channel: "telegram" }],
        ["keyword", { keyword: "nguyen", resolution: "all" }],
        ["botCategory", { botCategory: "bot" }],
        [
          "contactFilter",
          {
            contactFilter: group("or", { field: "tags", operator: "isEmpty" }),
          },
        ],
        ["default list", {}],
      ]

      test.each(
        FAMILY_FILTERS,
      )("%s pages every row once in both orders and the membership read agrees", async (_label, filters) => {
        const expected = await names(filters)
        const recentRows = await walkRows(filters, 3)
        const recent = recentRows.map((row) => row.name)

        expect(orderViolations(recentRows, "recentActivity")).toEqual([])
        // the check itself must see a reversed walk as out of order
        if (recentRows.length > 1) {
          expect(
            orderViolations([...recentRows].reverse(), "recentActivity"),
          ).not.toEqual([])
        }
        expect(new Set(recent).size).toBe(recent.length)
        expect([...recent].sort()).toEqual(expected)
        expect(recent).toEqual(await walk(filters, 500))

        // waitingLongest only lists unreplied rows (here every row with
        // activity has a contact message and no admin reply)
        const waiting: InboxListRequestFilters = {
          ...filters,
          replyState: "unreplied",
          order: "waitingLongest",
        }
        const pagedRows = await walkRows(waiting, 2)
        const paged = pagedRows.map((row) => row.name)
        expect(orderViolations(pagedRows, "waitingLongest")).toEqual([])
        if (pagedRows.length > 1) {
          expect(
            orderViolations([...pagedRows].reverse(), "waitingLongest"),
          ).not.toEqual([])
        }
        expect(new Set(paged).size).toBe(paged.length)
        expect([...paged].sort()).toEqual(await names(waiting))
        expect(paged).toEqual(await walk(waiting, 500))

        expect(await memberNames(filters)).toEqual(expected)
      })

      test("the membership read keeps the default blocked and archived restrictions", async () => {
        expect(await memberNames({}, ["un1", "un9", "un10"])).toEqual(["un1"])
        expect(
          await memberNames({ tags: ["blocked"] }, ["un1", "un10"]),
        ).toEqual(["un10"])
      })
    })

    describe("member scope", () => {
      // u1 is assigned: un7, fu1, ch1, b2, k1
      const scopeWhere = () =>
        conversationMemberScope.where({
          chatScope: "assigned",
          teamIds: [],
          userId: ref.u1,
        })

      test("stays an outer AND for every family", async () => {
        const options = { scopeWhere: scopeWhere() }

        expect(await names({ tags: ["unread"] }, options)).toEqual([
          "b2",
          "ch1",
          "k1",
          "un7",
        ])
        expect(await names({ tags: ["followUp"] }, options)).toEqual(["fu1"])
        expect(await names({ tags: ["blocked"] }, options)).toEqual([])
        expect(await names({ channel: "messenger" }, options)).toEqual(["ch1"])
        expect(await names({ keyword: "nguyen" }, options)).toEqual(["k1"])
        expect(await names({ botCategory: "human" }, options)).toEqual(["b2"])
        expect(
          await names(
            { contactFilter: group("and", tagIn(ref.tag.t1)) },
            options,
          ),
        ).toEqual(["k1"])
      })
    })
  },
)
