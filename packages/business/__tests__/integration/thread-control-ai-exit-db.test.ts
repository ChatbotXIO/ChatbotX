// @vitest-environment node

/**
 * How the guarded UPDATE of a routing transition and the tracking writes treat
 * `ContactInbox.threadAiExitReason`, on a real PostgreSQL: the value is decided
 * against the CURRENT row, so interleaved writers cannot apply an outcome that
 * was computed from a row that has since changed, and customer activity can
 * never revive the marker of an episode that already ended.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business exec dotenv -e ../../.env -- vitest run __tests__/integration/thread-control-ai-exit-db.test.ts`.
 */

import { db, inArray } from "@chatbotx.io/database/client"
import type {
  ThreadAiExitDecision,
  ThreadControlEvent,
  ThreadControlRole,
  ThreadControlState,
  ThreadOwnerRoleSource,
} from "@chatbotx.io/database/partials"
import { contactInboxRepository } from "@chatbotx.io/database/repositories"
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
import { contactInboxService } from "../../src/contact-inbox/service"
import {
  listInboxMembership,
  listInboxPage,
} from "../../src/conversation/inbox-list"
import {
  ownerEvidenceOf,
  resolveTakeBackDecision,
} from "../../src/thread-control/owner-evidence"
import { clearInferredOwnerLabels } from "../../src/thread-control/thread-recovery"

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
/** Meta's whole-second timestamps. */
const at = (ms: number): Date => new Date(Math.floor(ms / 1000) * 1000)

type RowSeed = {
  state: ThreadControlState
  role?: ThreadControlRole
  roleSource?: ThreadOwnerRoleSource
  exitReason?: "turnedOff" | "handedOver"
  lastEvent?: ThreadControlEvent
  updatedAgo?: number
  incomingAgo?: number
  /** How long ago the owner label was observed (default: as long ago as the last transition). */
  observedAgo?: number
  /** Milliseconds until the channel expiry (negative = already past). */
  expiresIn?: number
}

describe.skipIf(!realDatabaseUrl())(
  "threadAiExitReason in the guarded UPDATE and tracking writes",
  () => {
    const workspaceIds: string[] = []
    const userIds: string[] = []
    let workspaceId: string
    let inboxId: string

    beforeAll(async () => {
      const [user] = await db
        .insert(userModel)
        .values({ email: `exit-${Date.now()}-${Math.random()}@example.test` })
        .returning({ id: userModel.id })
      userIds.push(user.id)
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name: "exit", ownerId: user.id })
        .returning({ id: workspaceModel.id })
      workspaceId = workspace.id
      workspaceIds.push(workspace.id)
      await db.insert(workspaceMemberModel).values({
        id: createId(),
        workspaceId,
        userId: user.id,
        role: "owner",
      })
      inboxId = createId()
      await db.insert(inboxModel).values({
        id: inboxId,
        name: "exit",
        channel: "whatsapp",
        sourceId: `exit-${inboxId}`,
        workspaceId,
      })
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

    const seed = async (row: RowSeed) => {
      const [contact] = await db
        .insert(contactModel)
        .values({ workspaceId })
        .returning({ id: contactModel.id })
      const [conversation] = await db
        .insert(conversationModel)
        .values({ workspaceId, contactId: contact.id, sourceId: null })
        .returning({ id: conversationModel.id })
      const id = createId()
      await db.insert(contactInboxModel).values({
        id,
        originalContactId: contact.id,
        contactId: contact.id,
        inboxId,
        channel: "whatsapp",
        source: "direct",
        sourceId: `exit-${id}`,
        threadControlState: row.state,
        threadOwnerRole: row.role ?? null,
        threadOwnerRoleSource: row.roleSource ?? null,
        threadOwnerRoleObservedAt: row.roleSource
          ? agoMs(row.observedAgo ?? row.updatedAgo ?? 2 * HOUR)
          : null,
        threadAiExitReason: row.exitReason ?? null,
        threadControlLastEvent: row.lastEvent ?? null,
        threadControlUpdatedAt: at(Date.now() - (row.updatedAgo ?? HOUR)),
        lastIncomingMessageAt: agoMs(row.incomingAgo ?? HOUR),
        threadOwnerExpiresAt:
          row.expiresIn === undefined
            ? null
            : new Date(Date.now() + row.expiresIn),
      })
      return { id, contactId: contact.id, conversationId: conversation.id }
    }

    const reasonOf = async (id: string) =>
      (
        await db.query.contactInboxModel.findFirst({
          where: { id },
          columns: { threadAiExitReason: true },
        })
      )?.threadAiExitReason ?? null

    const apply = async (
      id: string,
      event: ThreadControlEvent,
      aiExit: ThreadAiExitDecision,
      occurredAt: Date = at(Date.now()),
      ownerRole: ThreadControlRole | null = null,
    ) =>
      await contactInboxRepository.applyThreadControlTransition({
        id,
        workspaceId,
        event,
        ownerRole,
        aiExit,
        occurredAt,
      })

    describe("interleaved writers decide against the current row", () => {
      test("an owner delivery whose job read the row before a hand-back keeps handedOver", async () => {
        // The job read a standby row; the hand-back landed first; the owner
        // delivery's decision (keepWhileOwned) is applied to the row as it is NOW.
        const { id } = await seed({
          state: "standby",
          role: "ai_agent",
          roleSource: "metaEvent",
          lastEvent: "standbyReceived",
        })
        const handBack = at(Date.now() - 2000)
        await apply(id, "controlPassed", { reason: "handedOver" }, handBack)
        expect(await reasonOf(id)).toBe("handedOver")

        await apply(id, "inboundReceived", {
          reason: null,
          keepWhileOwned: true,
        })

        expect(await reasonOf(id)).toBe("handedOver")
      })

      test("a hand-back that named nobody does not write over a newer foreign takeover", async () => {
        // The hand-back's snapshot said "AI-held standby"; a partner took the
        // thread (T2) before the hand-back (T3) was written.
        const { id } = await seed({
          state: "standby",
          role: "ai_agent",
          roleSource: "metaEvent",
          lastEvent: "standbyReceived",
          updatedAgo: 10_000,
        })
        await apply(
          id,
          "controlTaken",
          { reason: null },
          at(Date.now() - 5000),
          "escalation",
        )

        await apply(
          id,
          "controlPassed",
          { reason: "handedOver", requiresStoredAiOwner: true },
          at(Date.now() - 1000),
        )

        expect(await reasonOf(id)).toBeNull()
      })

      test("the same hand-back over a row still held by the AI is handedOver", async () => {
        const { id } = await seed({
          state: "standby",
          role: "ai_agent",
          roleSource: "ourAction",
          lastEvent: "standbyReceived",
        })

        await apply(id, "controlPassed", {
          reason: "handedOver",
          requiresStoredAiOwner: true,
        })

        expect(await reasonOf(id)).toBe("handedOver")
      })

      test("an AI label that was only inferred never confirms the hand-back", async () => {
        const { id } = await seed({
          state: "standby",
          role: "ai_agent",
          roleSource: "inferredLiveEveryone",
          lastEvent: "standbyReceived",
        })

        await apply(id, "controlPassed", {
          reason: "handedOver",
          requiresStoredAiOwner: true,
        })

        expect(await reasonOf(id)).toBeNull()
      })

      test("an exact redelivery keeps the stored value, even with a decision that would clear it", async () => {
        const { id } = await seed({
          state: "standby",
          role: "ai_agent",
          roleSource: "metaEvent",
          lastEvent: "standbyReceived",
        })
        const occurredAt = at(Date.now() - 1000)
        await apply(id, "controlPassed", { reason: "handedOver" }, occurredAt)

        await apply(id, "controlPassed", { reason: null }, occurredAt)

        expect(await reasonOf(id)).toBe("handedOver")
      })

      test("a different take, a release and a standby delivery each clear it", async () => {
        for (const event of [
          "controlTaken",
          "released",
          "standbyReceived",
        ] as const) {
          const { id } = await seed({
            state: "owned",
            exitReason: "turnedOff",
            lastEvent: "taken",
          })

          await apply(id, event, { reason: null })

          expect(await reasonOf(id)).toBeNull()
        }
      })

      test("an owner delivery after the thread went idle starts a new episode and clears it", async () => {
        const { id } = await seed({
          state: "owned",
          exitReason: "handedOver",
          lastEvent: "controlPassed",
          updatedAgo: 3 * 24 * HOUR,
          incomingAgo: 3 * 24 * HOUR,
        })

        await apply(id, "inboundReceived", {
          reason: null,
          keepWhileOwned: true,
        })

        expect(await reasonOf(id)).toBeNull()
      })
    })

    describe("tracking writes never revive an ended episode", () => {
      const track = async (ids: { id: string; contactId: string }) =>
        await contactInboxService.bulkUpdateTracking({
          rows: [
            {
              contactInboxId: ids.id,
              contactId: ids.contactId,
              workspaceId,
              lastMessageAt: new Date(),
              firstInteractionAt: null,
              lastIncomingMessageAt: new Date(),
            },
          ],
        })

      test("activity on an expired owned thread clears the marker instead of reviving it", async () => {
        const ids = await seed({
          state: "owned",
          exitReason: "handedOver",
          lastEvent: "controlPassed",
          updatedAgo: 3 * 24 * HOUR,
          incomingAgo: 3 * 24 * HOUR,
        })

        await track(ids)

        expect(await reasonOf(ids.id)).toBeNull()
      })

      test("activity inside the episode keeps it", async () => {
        const ids = await seed({
          state: "owned",
          exitReason: "turnedOff",
          lastEvent: "taken",
        })

        await track(ids)

        expect(await reasonOf(ids.id)).toBe("turnedOff")
      })

      test("the single-row tracking write behaves the same", async () => {
        const expired = await seed({
          state: "owned",
          exitReason: "turnedOff",
          lastEvent: "taken",
          updatedAgo: 3 * 24 * HOUR,
          incomingAgo: 3 * 24 * HOUR,
        })

        await contactInboxService.updateTracking({
          contactInboxId: expired.id,
          contactId: expired.contactId,
          workspaceId,
          data: { lastIncomingMessageAt: new Date() },
        })

        expect(await reasonOf(expired.id)).toBeNull()
      })
    })

    const roleOf = async (id: string) => {
      const row = await db.query.contactInboxModel.findFirst({
        where: { id },
        columns: { threadOwnerRole: true, threadOwnerRoleSource: true },
      })
      return {
        role: row?.threadOwnerRole ?? null,
        source: row?.threadOwnerRoleSource ?? null,
      }
    }

    /** What the list and the membership read both say about "AI handling" for this conversation. */
    const isHandling = async (conversationId: string): Promise<boolean[]> => {
      const filters = {
        providerAiState: "handling",
        resolution: "all",
      } as const
      const access = { includeEmailAndPhone: true }
      const page = await listInboxPage({
        workspaceId,
        filters,
        cursor: null,
        access,
        limit: 500,
        with: {},
      })
      const members = await listInboxMembership({
        workspaceId,
        filters,
        access,
        conversationIds: [conversationId],
      })
      return [
        page.rows.some((row) => row.id === conversationId),
        members.some((row) => row.id === conversationId),
      ]
    }

    describe("owner evidence", () => {
      const expiredAiStandby = {
        state: "standby",
        role: "ai_agent",
        roleSource: "metaEvent",
        lastEvent: "standbyReceived",
        updatedAgo: 30 * HOUR,
        incomingAgo: 30 * HOUR,
      } as const
      const expiredPartnerStandby = {
        state: "standby",
        role: "utility",
        roleSource: "metaEvent",
        lastEvent: "controlTaken",
        updatedAgo: 30 * HOUR,
        incomingAgo: 30 * HOUR,
      } as const

      const track = {
        bulk: async (ids: { id: string; contactId: string }) =>
          await contactInboxService.bulkUpdateTracking({
            rows: [
              {
                contactInboxId: ids.id,
                contactId: ids.contactId,
                workspaceId,
                lastMessageAt: new Date(),
                firstInteractionAt: null,
                lastIncomingMessageAt: new Date(),
              },
            ],
          }),
        single: async (ids: { id: string; contactId: string }) =>
          await contactInboxService.updateTracking({
            contactInboxId: ids.id,
            contactId: ids.contactId,
            workspaceId,
            data: { lastIncomingMessageAt: new Date() },
          }),
      }

      /** What the lazy take-back decides for the row now, against a customer message that just arrived. */
      const takeBackReason = async (id: string) => {
        const row = await db.query.contactInboxModel.findFirst({
          where: { id },
        })
        if (!row) {
          throw new Error("no row")
        }
        return resolveTakeBackDecision({
          evidence: ownerEvidenceOf(row),
          customerMessageAt: new Date(),
          ownRoles: [],
        }).reason
      }

      test.each([
        "bulk",
        "single",
      ] as const)("tracking (%s) on an expired AI standby leaves its evidence as it was, and the row stays out of AI handling", async (sink) => {
        const ids = await seed(expiredAiStandby)

        await track[sink](ids)

        expect(await roleOf(ids.id)).toEqual({
          role: "ai_agent",
          source: "metaEvent",
        })
        expect(await isHandling(ids.conversationId)).toEqual([false, false])
      })

      test.each([
        "bulk",
        "single",
      ] as const)("tracking (%s) on an expired partner standby keeps its evidence old: the lazy take-back still sees stale evidence and takes", async (sink) => {
        const ids = await seed(expiredPartnerStandby)

        await track[sink](ids)

        expect(await roleOf(ids.id)).toEqual({
          role: "utility",
          source: "metaEvent",
        })
        expect(await takeBackReason(ids.id)).toBe("staleEvidence")
      })

      test("an unnamed standby delivery on an expired partner standby keeps the evidence old too", async () => {
        const ids = await seed(expiredPartnerStandby)

        await contactInboxRepository.applyThreadControlTransition({
          id: ids.id,
          workspaceId,
          event: "standbyReceived",
          ownerRole: "utility",
          inheritStandbyOwner: true,
          occurredAt: at(Date.now()),
        })

        expect(await roleOf(ids.id)).toEqual({
          role: "utility",
          source: "metaEvent",
        })
        expect(await takeBackReason(ids.id)).toBe("staleEvidence")
      })

      test.each([
        "bulk",
        "single",
      ] as const)("an inferred AI label that went idle and was tracked (%s) is still cleared by the audience-change cleanup", async (sink) => {
        const ids = await seed({
          state: "standby",
          role: "ai_agent",
          roleSource: "inferredLiveEveryone",
          lastEvent: "standbyReceived",
          updatedAgo: 30 * HOUR,
          incomingAgo: 30 * HOUR,
        })

        await track[sink](ids)
        await clearInferredOwnerLabels({ workspaceId, inboxId })

        expect(await roleOf(ids.id)).toEqual({ role: null, source: null })
      })

      test("activity inside a live episode keeps the evidence, and the row is listed under AI handling", async () => {
        const ids = await seed({
          state: "standby",
          role: "ai_agent",
          roleSource: "metaEvent",
          lastEvent: "standbyReceived",
        })

        await track.single(ids)

        expect((await roleOf(ids.id)).source).toBe("metaEvent")
        expect(await isHandling(ids.conversationId)).toEqual([true, true])
      })

      test("an unnamed standby delivery inherits the owner of the CURRENT row, not of the snapshot it read", async () => {
        // The delivery read an active AI standby (T1); a partner took the thread
        // (T2) before the delivery (T3) was written.
        const ids = await seed({
          state: "standby",
          role: "ai_agent",
          roleSource: "metaEvent",
          lastEvent: "standbyReceived",
          updatedAgo: 10_000,
        })
        await contactInboxRepository.applyThreadControlTransition({
          id: ids.id,
          workspaceId,
          event: "controlTaken",
          ownerRole: "escalation",
          ownerRoleProvenance: { source: "metaEvent", observedAt: new Date() },
          occurredAt: at(Date.now() - 5000),
        })

        await contactInboxRepository.applyThreadControlTransition({
          id: ids.id,
          workspaceId,
          event: "standbyReceived",
          // What the stale snapshot said.
          ownerRole: "ai_agent",
          ownerRoleProvenance: { source: "metaEvent", observedAt: new Date() },
          inheritStandbyOwner: true,
          occurredAt: at(Date.now() - 1000),
        })

        expect(await roleOf(ids.id)).toEqual({
          role: "escalation",
          source: "metaEvent",
        })
        expect(await isHandling(ids.conversationId)).toEqual([false, false])
      })

      test("a provider expiry that passed ends the episode: the next unnamed delivery clears the expiry but not into fresh AI evidence", async () => {
        // AI observed 2h ago, the provider's expiry passed 1h ago: well inside the 24h window.
        const ids = await seed({
          state: "standby",
          role: "ai_agent",
          roleSource: "metaEvent",
          lastEvent: "standbyReceived",
          updatedAgo: 2 * HOUR,
          incomingAgo: 2 * HOUR,
          expiresIn: -HOUR,
        })

        await contactInboxRepository.applyThreadControlTransition({
          id: ids.id,
          workspaceId,
          event: "standbyReceived",
          ownerRole: "ai_agent",
          inheritStandbyOwner: true,
          // What the service does for a new standby session.
          threadOwnerExpiresAt: null,
          occurredAt: at(Date.now()),
        })

        expect(await roleOf(ids.id)).toEqual({ role: "ai_agent", source: null })
        expect(await isHandling(ids.conversationId)).toEqual([false, false])

        // ... and it cannot justify an unnamed hand-back as "AI handed over".
        await contactInboxRepository.applyThreadControlTransition({
          id: ids.id,
          workspaceId,
          event: "controlPassed",
          ownerRole: null,
          aiExit: { reason: "handedOver", requiresStoredAiOwner: true },
          occurredAt: at(Date.now() + 1000),
        })
        expect(await reasonOf(ids.id)).toBeNull()
      })

      test("a provider expiry still in the future keeps the evidence through an unnamed delivery", async () => {
        const ids = await seed({
          state: "standby",
          role: "ai_agent",
          roleSource: "metaEvent",
          lastEvent: "standbyReceived",
          updatedAgo: 2 * HOUR,
          incomingAgo: 2 * HOUR,
          expiresIn: HOUR,
        })

        await contactInboxRepository.applyThreadControlTransition({
          id: ids.id,
          workspaceId,
          event: "standbyReceived",
          ownerRole: "ai_agent",
          inheritStandbyOwner: true,
          occurredAt: at(Date.now()),
        })

        expect((await roleOf(ids.id)).source).toBe("metaEvent")
        expect(await isHandling(ids.conversationId)).toEqual([true, true])
      })

      test("a hand-back that named nobody does not count evidence older than the episode", async () => {
        const ids = await seed({
          ...expiredAiStandby,
          updatedAgo: 1000,
          incomingAgo: 1000,
          observedAgo: 30 * HOUR,
        })

        await contactInboxRepository.applyThreadControlTransition({
          id: ids.id,
          workspaceId,
          event: "controlPassed",
          ownerRole: null,
          aiExit: { reason: "handedOver", requiresStoredAiOwner: true },
          occurredAt: at(Date.now()),
        })

        expect(await reasonOf(ids.id)).toBeNull()
      })
    })
  },
)
