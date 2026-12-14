// @vitest-environment node

/**
 * The `providerAiState` filter of the inbox list (the channel provider's
 * business AI on a conversation-routing thread: `handling`, `turnedOff`,
 * `handedOver`) against real rows, through the one entry point both the public
 * and private lists use (`listInboxPage`) and the membership read the builder
 * runs after realtime events (`listInboxMembership`). Every expectation is
 * written by hand over a seeded workspace; a second workspace proves isolation.
 * Fixtures are committed and removed in `afterAll` (deleting the workspaces
 * cascades to everything below them).
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business exec dotenv -e ../../.env -- vitest run __tests__/integration/inbox-list-provider-ai-db.test.ts`.
 */

import { db, inArray } from "@chatbotx.io/database/client"
import type {
  InboxProviderAiState,
  ThreadAiExitReason,
  ThreadControlRole,
  ThreadControlState,
  ThreadOwnerRoleSource,
} from "@chatbotx.io/database/partials"
import type { InboxListCursor } from "@chatbotx.io/database/repositories"
import {
  contactInboxModel,
  contactModel,
  conversationModel,
  inboxModel,
  userModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeAll, describe, expect, test } from "vitest"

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

const HOUR = 60 * 60 * 1000
const agoMs = (ms: number): Date => new Date(Date.now() - ms)
const inMs = (ms: number): Date => new Date(Date.now() + ms)

type InboxName = "wa" | "wa2" | "ms" | "ig" | "otherWorkspaceWa"

/** One routing contact inbox of a seeded contact. */
type RoutedInbox = {
  inbox: InboxName
  state: ThreadControlState
  role?: ThreadControlRole
  roleSource?: ThreadOwnerRoleSource | null
  exitReason?: ThreadAiExitReason
  /** How long ago the last transition and the customer's last message were (default: 1 hour). */
  idleFor?: number
  /** How long ago the owner label was observed (default: as long ago as the thread's activity). */
  observedAgo?: number
  /** Milliseconds until the channel expiry (negative = already past). */
  expiresIn?: number
}

const CHANNEL_OF_INBOX: Record<InboxName, string> = {
  wa: "whatsapp",
  wa2: "whatsapp",
  ms: "messenger",
  ig: "instagram",
  otherWorkspaceWa: "whatsapp",
}

type Seed = {
  inboxes: RoutedInbox[]
  /** Extra threads of the same contact; only its canonical DM may ever match. */
  threads?: { name: string; sourceId: string }[]
  /** The contact's workspace (default: the first). */
  workspace?: "a" | "b"
}

const AI = {
  role: "ai_agent",
  roleSource: "metaEvent",
} as const satisfies Partial<RoutedInbox>

/**
 * Name -> seed. h*: handling, o*: turnedOff, d*: handedOver, the rest are
 * traps: wrong channel, unreliable label, expired, another workspace.
 */
const SEEDS: Record<string, Seed> = {
  // handling: standby, held by an AI role that Meta or we named
  h1: {
    inboxes: [{ inbox: "wa", state: "standby", ...AI }],
    threads: [
      { name: "h1Comment", sourceId: "ext-post-1" },
      { name: "h1Email", sourceId: "email:h1" },
      { name: "h1Review", sourceId: "review:11640681410281472" },
    ],
  },
  h2: {
    inboxes: [
      {
        inbox: "wa",
        state: "standby",
        role: "ai_agent",
        roleSource: "ourAction",
      },
    ],
  },
  hMessenger: {
    inboxes: [{ inbox: "ms", state: "standby", ...AI }],
  },
  // 24h rule: just inside the window is still handling, just outside is idle
  hInside24h: {
    inboxes: [
      { inbox: "wa", state: "standby", ...AI, idleFor: 24 * HOUR - 60_000 },
    ],
  },
  hOutside24h: {
    inboxes: [
      { inbox: "wa", state: "standby", ...AI, idleFor: 24 * HOUR + 60_000 },
    ],
  },
  // a channel expiry replaces the 24h rule
  hExpiryFuture: {
    inboxes: [
      {
        inbox: "ms",
        state: "standby",
        ...AI,
        idleFor: 48 * HOUR,
        expiresIn: HOUR,
      },
    ],
  },
  hExpiryPast: {
    inboxes: [
      {
        inbox: "ms",
        state: "standby",
        ...AI,
        idleFor: HOUR,
        expiresIn: -1000,
      },
    ],
  },
  // confirmed AI ownership of an episode that ended, then new activity: the
  // evidence is older than the current episode's window
  hStaleEvidence: {
    inboxes: [{ inbox: "wa", state: "standby", ...AI, observedAgo: 30 * HOUR }],
  },
  // labels that are not proof of the AI owner
  hInferred: {
    inboxes: [
      {
        inbox: "wa",
        state: "standby",
        role: "ai_agent",
        roleSource: "inferredLiveEveryone",
      },
    ],
  },
  hNoProvenance: {
    inboxes: [
      { inbox: "wa", state: "standby", role: "ai_agent", roleSource: null },
    ],
  },
  hOtherPartner: {
    inboxes: [
      {
        inbox: "wa",
        state: "standby",
        role: "escalation",
        roleSource: "metaEvent",
      },
    ],
  },
  // one contact, two routing inboxes of the same channel: still one row
  hTwoInboxes: {
    inboxes: [
      { inbox: "wa", state: "standby", ...AI },
      { inbox: "wa2", state: "standby", ...AI },
    ],
  },

  // turnedOff: we took the thread back after the agent was confirmed off
  o1: {
    inboxes: [{ inbox: "wa", state: "owned", exitReason: "turnedOff" }],
    threads: [{ name: "o1Email", sourceId: "email:o1" }],
  },
  oExpired: {
    inboxes: [
      {
        inbox: "wa",
        state: "owned",
        exitReason: "turnedOff",
        idleFor: 24 * HOUR + 60_000,
      },
    ],
  },
  oNoReason: { inboxes: [{ inbox: "wa", state: "owned" }] },

  // handedOver: the AI handed the thread back to us
  d1: {
    inboxes: [{ inbox: "wa", state: "owned", exitReason: "handedOver" }],
  },
  dMessenger: {
    inboxes: [{ inbox: "ms", state: "owned", exitReason: "handedOver" }],
  },
  dExpired: {
    inboxes: [
      {
        inbox: "wa",
        state: "owned",
        exitReason: "handedOver",
        idleFor: 48 * HOUR,
      },
    ],
  },
  // a reason on a thread that is no longer owned never matches
  dStandby: {
    inboxes: [
      {
        inbox: "wa",
        state: "standby",
        role: "customer_service",
        roleSource: "metaEvent",
        exitReason: "handedOver",
      },
    ],
  },

  // channel correlation: the AI predicate and the channel must hold on the SAME inbox
  mixed: {
    inboxes: [
      { inbox: "wa", state: "standby", ...AI },
      { inbox: "ms", state: "owned", exitReason: "handedOver" },
    ],
  },

  // not a routing channel
  igAi: { inboxes: [{ inbox: "ig", state: "standby", ...AI }] },

  // another workspace's inbox on a contact of this one, and a contact of another workspace
  crossWorkspaceInbox: {
    inboxes: [{ inbox: "otherWorkspaceWa", state: "standby", ...AI }],
  },
  otherWorkspaceContact: {
    workspace: "b",
    inboxes: [{ inbox: "otherWorkspaceWa", state: "standby", ...AI }],
  },
}

describe.skipIf(!realDatabaseUrl())(
  "providerAiState inbox filter on real rows",
  () => {
    const workspaceIds: string[] = []
    const userIds: string[] = []
    let wsA: string
    let wsB: string
    const inboxId = new Map<InboxName, string>()
    const nameById = new Map<string, string>()
    const idByName = new Map<string, string>()

    const newUser = async (label: string): Promise<string> => {
      const [user] = await db
        .insert(userModel)
        .values({
          email: `pai-${label}-${Date.now()}-${Math.random()}@example.test`,
        })
        .returning({ id: userModel.id })
      userIds.push(user.id)
      return user.id
    }

    const newWorkspace = async (ownerId: string): Promise<string> => {
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name: "pai", ownerId })
        .returning({ id: workspaceModel.id })
      workspaceIds.push(workspace.id)
      await db.insert(workspaceMemberModel).values({
        id: createId(),
        workspaceId: workspace.id,
        userId: ownerId,
        role: "owner",
      })
      return workspace.id
    }

    const newInbox = async (
      name: InboxName,
      workspaceId: string,
      channel: string,
    ): Promise<void> => {
      const id = createId()
      await db.insert(inboxModel).values({
        id,
        name,
        channel,
        sourceId: `${name}-${id}`,
        workspaceId,
      })
      inboxId.set(name, id)
    }

    const seedContact = async (name: string, seed: Seed): Promise<void> => {
      const workspaceId = seed.workspace === "b" ? wsB : wsA
      const [contact] = await db
        .insert(contactModel)
        .values({ workspaceId })
        .returning({ id: contactModel.id })
      const dm = await db
        .insert(conversationModel)
        .values({ workspaceId, contactId: contact.id, sourceId: null })
        .returning({ id: conversationModel.id })
      idByName.set(name, dm[0].id)
      nameById.set(dm[0].id, name)
      for (const thread of seed.threads ?? []) {
        const [row] = await db
          .insert(conversationModel)
          .values({
            workspaceId,
            contactId: contact.id,
            sourceId: thread.sourceId,
          })
          .returning({ id: conversationModel.id })
        idByName.set(thread.name, row.id)
        nameById.set(row.id, thread.name)
      }
      for (const routed of seed.inboxes) {
        const idleAt = agoMs(routed.idleFor ?? HOUR)
        const owningInbox = inboxId.get(routed.inbox)
        if (!owningInbox) {
          throw new Error(`inbox ${routed.inbox} was not seeded`)
        }
        await db.insert(contactInboxModel).values({
          id: createId(),
          originalContactId: contact.id,
          contactId: contact.id,
          inboxId: owningInbox,
          channel: CHANNEL_OF_INBOX[routed.inbox],
          source: "direct",
          sourceId: `${name}-${routed.inbox}-${createId()}`,
          threadControlState: routed.state,
          threadOwnerRole: routed.role ?? null,
          threadOwnerRoleSource: routed.roleSource ?? null,
          threadOwnerRoleObservedAt: routed.roleSource
            ? agoMs(routed.observedAgo ?? routed.idleFor ?? HOUR)
            : null,
          threadAiExitReason: routed.exitReason ?? null,
          threadControlUpdatedAt: idleAt,
          lastIncomingMessageAt: idleAt,
          threadOwnerExpiresAt:
            routed.expiresIn === undefined ? null : inMs(routed.expiresIn),
        })
      }
    }

    beforeAll(async () => {
      wsA = await newWorkspace(await newUser("a"))
      wsB = await newWorkspace(await newUser("b"))
      await newInbox("wa", wsA, "whatsapp")
      await newInbox("wa2", wsA, "whatsapp")
      await newInbox("ms", wsA, "messenger")
      await newInbox("ig", wsA, "instagram")
      await newInbox("otherWorkspaceWa", wsB, "whatsapp")
      for (const [name, seed] of Object.entries(SEEDS)) {
        await seedContact(name, seed)
      }
    })

    afterAll(async () => {
      if (workspaceIds.length > 0) {
        await db
          .delete(workspaceModel)
          .where(inArray(workspaceModel.id, workspaceIds))
      }
      if (userIds.length > 0) {
        await db.delete(userModel).where(inArray(userModel.id, userIds))
      }
    })

    const access = { includeEmailAndPhone: true }

    const run = async (
      filters: InboxListRequestFilters,
      options: { cursor?: InboxListCursor | null; limit?: number } = {},
    ) =>
      await listInboxPage({
        workspaceId: wsA,
        filters: { resolution: "all", ...filters },
        cursor: options.cursor ?? null,
        access,
        limit: options.limit ?? 500,
        with: {},
      })

    /** The seeded conversations a filter returns, as sorted names. */
    const names = async (filters: InboxListRequestFilters): Promise<string[]> =>
      (await run(filters)).rows
        .map((row) => nameById.get(row.id))
        .filter((name): name is string => name !== undefined)
        .sort()

    const state = (
      providerAiState: InboxProviderAiState,
      channel?: "whatsapp" | "messenger",
    ): InboxListRequestFilters => ({
      providerAiState,
      ...(channel ? { channel } : {}),
    })

    describe("handling", () => {
      test("is an unexpired standby held by an AI role named by Meta or by us, on any routing channel", async () => {
        expect(await names(state("handling"))).toEqual(
          [
            "h1",
            "h2",
            "hExpiryFuture",
            "hInside24h",
            "hMessenger",
            "hTwoInboxes",
            "mixed",
          ].sort(),
        )
      })

      test("an inferred label, a label with no provenance and another partner never match", async () => {
        const listed = await names(state("handling"))

        for (const excluded of [
          "hInferred",
          "hNoProvenance",
          "hOtherPartner",
        ]) {
          expect(listed).not.toContain(excluded)
        }
      })

      test("the 24h rule and the channel expiry end it at their boundaries", async () => {
        const listed = await names(state("handling"))

        expect(listed).toContain("hInside24h")
        expect(listed).not.toContain("hOutside24h")
        expect(listed).toContain("hExpiryFuture")
        expect(listed).not.toContain("hExpiryPast")
        // Evidence older than the episode's window never counts, however fresh the thread is.
        expect(listed).not.toContain("hStaleEvidence")
      })
    })

    describe("turnedOff and handedOver", () => {
      test("turnedOff is an unexpired owned thread with that exit reason", async () => {
        expect(await names(state("turnedOff"))).toEqual(["o1"])
      })

      test("handedOver is an unexpired owned thread with that exit reason, on either channel", async () => {
        expect(await names(state("handedOver"))).toEqual(
          ["d1", "dMessenger", "mixed"].sort(),
        )
      })

      test("an expired owned thread, a reason on a standby thread and an owned thread with no reason never match", async () => {
        const all = [
          ...(await names(state("turnedOff"))),
          ...(await names(state("handedOver"))),
        ]

        for (const excluded of [
          "oExpired",
          "dExpired",
          "dStandby",
          "oNoReason",
        ]) {
          expect(all).not.toContain(excluded)
        }
      })
    })

    describe("channel", () => {
      test("the requested channel and the AI predicate must hold on the same contact inbox", async () => {
        // `mixed`: WhatsApp is handling, Messenger handed over.
        expect(await names(state("handling", "whatsapp"))).toContain("mixed")
        expect(await names(state("handling", "messenger"))).not.toContain(
          "mixed",
        )
        expect(await names(state("handedOver", "messenger"))).toContain("mixed")
        expect(await names(state("handedOver", "whatsapp"))).not.toContain(
          "mixed",
        )
      })

      test("each routing channel keeps only its own rows", async () => {
        expect(await names(state("handling", "messenger"))).toEqual(
          ["hExpiryFuture", "hMessenger"].sort(),
        )
        expect(await names(state("handedOver", "messenger"))).toEqual(
          ["dMessenger", "mixed"].sort(),
        )
        expect(await names(state("handling", "whatsapp"))).not.toContain(
          "hMessenger",
        )
      })

      test("omnichannel restricts no channel", async () => {
        expect(
          await names({ providerAiState: "handling", channel: "omnichannel" }),
        ).toEqual(await names(state("handling")))
      })

      test("instagram has no routing: its contact never matches", async () => {
        expect(await names(state("handling"))).not.toContain("igAi")
        expect(
          await names({ providerAiState: "handling", channel: "instagram" }),
        ).toEqual([])
      })
    })

    describe("rows", () => {
      test("only the canonical direct chat matches, never a comment, email or review thread of the contact", async () => {
        const listed = await names(state("handling"))

        expect(listed).toContain("h1")
        for (const thread of ["h1Comment", "h1Email", "h1Review", "o1Email"]) {
          expect(listed).not.toContain(thread)
        }
        expect(await names(state("turnedOff"))).not.toContain("o1Email")
      })

      test("a contact with several matching contact inboxes is listed once, in every page size", async () => {
        const listed = await names(state("handling"))
        expect(listed.filter((name) => name === "hTwoInboxes")).toHaveLength(1)

        const seen: string[] = []
        let cursor: InboxListCursor | null = null
        for (let page = 0; page < 50; page++) {
          const result = await run(state("handling"), { cursor, limit: 2 })
          seen.push(...result.rows.map((row) => nameById.get(row.id) ?? row.id))
          if (!result.nextCursor) {
            break
          }
          cursor = result.nextCursor
        }
        expect([...seen].sort()).toEqual(listed)
        expect(new Set(seen).size).toBe(seen.length)
      })

      test("another workspace's inbox or contact never matches", async () => {
        const listed = await names(state("handling"))

        expect(listed).not.toContain("crossWorkspaceInbox")
        expect(listed).not.toContain("otherWorkspaceContact")
      })

      test("combines with the local bot filters by AND", async () => {
        expect(
          await names({ providerAiState: "handling", botEnabled: false }),
        ).toEqual([])
        expect(
          await names({ providerAiState: "handling", botCategory: "bot" }),
        ).toEqual(await names(state("handling")))
        expect(
          await names({ providerAiState: "handling", aiState: "paused" }),
        ).toEqual([])
      })
    })

    describe("membership", () => {
      test("the membership read agrees with the list for every state and channel", async () => {
        const everyConversation = [...idByName.values()]
        const cases: InboxListRequestFilters[] = [
          state("handling"),
          state("turnedOff"),
          state("handedOver"),
          state("handling", "whatsapp"),
          state("handedOver", "messenger"),
        ]

        for (const filters of cases) {
          const listed = await names(filters)
          const members = await listInboxMembership({
            workspaceId: wsA,
            filters: { resolution: "all", ...filters },
            access,
            conversationIds: everyConversation,
          })

          expect(
            members.map((row) => nameById.get(row.id) ?? row.id).sort(),
          ).toEqual(listed)
        }
      })
    })
  },
)
