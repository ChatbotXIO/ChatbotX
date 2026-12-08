// @vitest-environment node

/**
 * Auto send occurrences (tag, reply, template, keyword rules) against a real
 * Postgres: the pending conversion is stored in the transaction of the write
 * that made the occurrence happen, a rollback leaves neither, replays collide on
 * the deterministic key, `oncePerDay` and `everyOccurrence` differ as designed,
 * and a failed enqueue after the commit leaves a pending row for the redrive.
 *
 * Opt-in like the other `__tests__/integration` suites: skipped unless
 * `DATABASE_URL` points at a reachable database with the conversions migrations
 * applied. Commits for real, so each test deletes its workspace and owner.
 */

import { type DatabaseClient, db, eq } from "@chatbotx.io/database/client"
import { adsConversionRuleRepository } from "@chatbotx.io/database/repositories"
import {
  adsConversionEventModel,
  contactsToTagsModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  realDatabaseUrl,
  seedContactChat,
  seedInbox,
  seedMessengerIntegration,
  seedOwner,
  seedWorkspace,
} from "../helpers/conversion-seed"

vi.hoisted(() => {
  process.env.DATABASE_POOL_MAX ??= "2"
})

const enqueueIntegrationJob = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  enqueueIntegrationJob,
}))
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@chatbotx.io/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/events")>()),
  emitTagApplied: vi.fn().mockResolvedValue(undefined),
  emitTagRemoved: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("../../src/platform/realtime-broadcast", () => ({
  queueWorkspaceRealtimeEvent: vi.fn().mockResolvedValue(undefined),
}))

const { tagService } = await import("../../src/tag/service")
const { tagSyncService } = await import("../../src/tag/sync.service")
const { adsConversionService } = await import(
  "../../src/ads-conversion/service"
)
const { contactService } = await import("../../src/contact")

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)(
  "rule occurrences, with their source write",
  () => {
    const created: { workspaceId: string; userId: string }[] = []

    afterEach(async () => {
      vi.restoreAllMocks()
      enqueueIntegrationJob.mockReset()
      for (const { workspaceId, userId } of created.splice(0)) {
        await db
          .delete(workspaceModel)
          .where(eq(workspaceModel.id, workspaceId))
        await db.delete(userModel).where(eq(userModel.id, userId))
      }
    })

    /** A Messenger page, a contact that came from an ad on it, a tag and a rule on that tag. */
    const seed = async (frequency: "oncePerDay" | "everyOccurrence") => {
      vi.spyOn(tagSyncService, "enqueueAttach").mockResolvedValue(undefined)
      vi.spyOn(tagSyncService, "enqueueAttachMany").mockResolvedValue(undefined)
      vi.spyOn(contactService, "invalidate").mockResolvedValue(undefined)
      enqueueIntegrationJob.mockResolvedValue(undefined)
      const suffix = createId()
      const userId = await seedOwner(db, `rule-occ-${suffix}@example.test`)
      const workspaceId = await seedWorkspace(db, {
        name: `rule-occ-${suffix}`,
        ownerId: userId,
      })
      created.push({ workspaceId, userId })
      const inboxId = await seedInbox(db, {
        name: "rule-occ",
        channel: "messenger",
        sourceId: `rule-occ-${suffix}`,
        workspaceId,
      })
      const integrationId = await seedMessengerIntegration(db, {
        pageId: `page-${suffix}`,
        name: "rule-occ",
        workspaceId,
        inboxId,
        datasetId: "ds-1",
        hasCapiScope: true,
      })
      const { contactId, contactInboxId } = await seedContactChat(db, {
        workspaceId,
        inboxId,
        sourceId: `psid-${suffix}`,
        contactInbox: { referral: { adId: "ad-1", source: "ADS" } },
      })
      const [tag] = await tagService.upsertByNames({
        workspaceId,
        names: [`occ-tag-${suffix}`],
      })
      const rule = await adsConversionRuleRepository.create({
        workspaceId,
        channel: "messenger",
        integrationMessengerId: integrationId,
        eventType: "lead",
        trigger: { type: "tagApplied", tagIds: [tag?.id ?? ""] },
        frequency,
      })
      return {
        workspaceId,
        contactId,
        contactInboxId,
        tagId: tag?.id ?? "",
        ruleId: rule.id,
      }
    }

    const events = (workspaceId: string) =>
      db
        .select()
        .from(adsConversionEventModel)
        .where(eq(adsConversionEventModel.workspaceId, workspaceId))

    const links = (contactId: string) =>
      db
        .select()
        .from(contactsToTagsModel)
        .where(eq(contactsToTagsModel.contactId, contactId))

    const attach = (s: Awaited<ReturnType<typeof seed>>, tx?: DatabaseClient) =>
      tagService.attachToContact({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        tagIds: [s.tagId],
        tx,
      })

    test("attaching the tag stores the pending conversion with the link, and queues its send after the commit", async () => {
      const s = await seed("oncePerDay")

      await attach(s)

      const rows = await events(s.workspaceId)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        source: "rule",
        capiStatus: "pending",
        contactInboxId: s.contactInboxId,
      })
      expect(rows[0]?.sourceEventId).toMatch(
        new RegExp(`^rule-${s.ruleId}-inbox-${s.contactInboxId}-\\d{8}$`),
      )
      expect(enqueueIntegrationJob).toHaveBeenCalledTimes(1)
    })

    test("a rollback leaves neither the link nor the conversion", async () => {
      const s = await seed("oncePerDay")

      await expect(
        db.transaction(async (tx) => {
          await attach(s, tx)
          throw new Error("rolled back")
        }),
      ).rejects.toThrow("rolled back")

      expect(await links(s.contactId)).toEqual([])
      expect(await events(s.workspaceId)).toEqual([])
      expect(enqueueIntegrationJob).not.toHaveBeenCalled()
    })

    test("a caller-owned transaction commits the conversion with its write and leaves the send to the redrive", async () => {
      const s = await seed("oncePerDay")

      await db.transaction(async (tx) => {
        await attach(s, tx)
      })

      expect(await events(s.workspaceId)).toHaveLength(1)
      expect(enqueueIntegrationJob).not.toHaveBeenCalled()
    })

    test("a failed enqueue after the commit loses nothing: the row is pending for the redrive", async () => {
      const s = await seed("oncePerDay")
      enqueueIntegrationJob.mockRejectedValue(new Error("redis down"))

      await attach(s)

      const rows = await events(s.workspaceId)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.capiStatus).toBe("pending")
    })

    test("oncePerDay: detaching and re-attaching the same day sends one conversion", async () => {
      const s = await seed("oncePerDay")

      await attach(s)
      await tagService.detachFromContact({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        tagIds: [s.tagId],
      })
      await attach(s)

      expect(await events(s.workspaceId)).toHaveLength(1)
    })

    test("everyOccurrence: every real attach is its own conversion, and a replay of a stored occurrence adds none", async () => {
      const s = await seed("everyOccurrence")

      await attach(s)
      await tagService.detachFromContact({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        tagIds: [s.tagId],
      })
      await attach(s)
      // Already linked: nothing is inserted, so nothing is an occurrence.
      await attach(s)

      const rows = await events(s.workspaceId)
      expect(rows).toHaveLength(2)
      expect(new Set(rows.map((row) => row.sourceEventId)).size).toBe(2)
    })

    test("the same occurrence stored twice (a redelivered message) is one row, for either frequency", async () => {
      const s = await seed("everyOccurrence")
      const subject = {
        contactId: s.contactId,
        contactInboxId: s.contactInboxId,
        occurredAt: new Date(),
        occurrenceId: "msg-1",
        occurrence: { type: "tagApplied" as const, tagId: s.tagId },
      }

      await adsConversionService.recordRuleOccurrencesNow({
        workspaceId: s.workspaceId,
        subjects: [subject],
      })
      await adsConversionService.recordRuleOccurrencesNow({
        workspaceId: s.workspaceId,
        subjects: [subject],
      })

      expect(await events(s.workspaceId)).toHaveLength(1)
    })

    test("oncePerDay takes its day from the occurrence time: two moments on either side of midnight UTC are two conversions", async () => {
      const s = await seed("oncePerDay")
      const at = (iso: string) => ({
        contactId: s.contactId,
        contactInboxId: s.contactInboxId,
        occurredAt: new Date(iso),
        occurrenceId: createId(),
        occurrence: { type: "tagApplied" as const, tagId: s.tagId },
      })

      await adsConversionService.recordRuleOccurrencesNow({
        workspaceId: s.workspaceId,
        subjects: [
          at("2026-12-04T23:59:59.000Z"),
          at("2026-12-04T00:00:01.000Z"),
        ],
      })
      await adsConversionService.recordRuleOccurrencesNow({
        workspaceId: s.workspaceId,
        subjects: [at("2026-12-05T00:00:00.000Z")],
      })

      const keys = (await events(s.workspaceId)).map((row) => row.sourceEventId)
      expect(keys.sort()).toEqual([
        `rule-${s.ruleId}-inbox-${s.contactInboxId}-20261204`,
        `rule-${s.ruleId}-inbox-${s.contactInboxId}-20261205`,
      ])
    })

    test("a template sent to an ad-attributed chat: every send is a conversion for an everyOccurrence rule, and a redelivered send is none", async () => {
      const s = await seed("oncePerDay")
      const integration = await db.query.integrationMessengerModel.findFirst({
        where: { workspaceId: s.workspaceId },
      })
      const rule = await adsConversionRuleRepository.create({
        workspaceId: s.workspaceId,
        channel: "messenger",
        integrationMessengerId: integration?.id ?? "",
        eventType: "purchase",
        trigger: { type: "templateSent", templateIds: ["tpl-1"] },
        frequency: "everyOccurrence",
        valueSource: "none",
      })
      const sent = (messageId: string, templateId = "tpl-1") => ({
        contactId: s.contactId,
        contactInboxId: s.contactInboxId,
        occurredAt: new Date(),
        occurrenceId: messageId,
        occurrence: { type: "templateSent" as const, templateId },
      })

      await adsConversionService.recordRuleOccurrencesNow({
        workspaceId: s.workspaceId,
        subjects: [sent("tm-1")],
      })
      await adsConversionService.recordRuleOccurrencesNow({
        workspaceId: s.workspaceId,
        subjects: [sent("tm-2")],
      })
      // The same send redelivered, and a send of a template the rule does not name.
      await adsConversionService.recordRuleOccurrencesNow({
        workspaceId: s.workspaceId,
        subjects: [sent("tm-1"), sent("tm-3", "other-template")],
      })

      const keys = (await events(s.workspaceId)).map((row) => row.sourceEventId)
      expect(keys.sort()).toEqual([
        `rule-${rule.id}-inbox-${s.contactInboxId}-occ-tm-1`,
        `rule-${rule.id}-inbox-${s.contactInboxId}-occ-tm-2`,
      ])
    })
  },
)
