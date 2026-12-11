// @vitest-environment node

/**
 * Every business-layer writer of `ContactToTag` advances
 * `Contact.tagsChangedAt` for exactly the contacts whose links it really
 * inserted or deleted, on a real Postgres: a repeated attach or a detach of a
 * tag the contact does not carry changes no link and so leaves the stamp
 * alone. The database-layer writers are covered by
 * `packages/database/__tests__/integration/contact-tags-changed.test.ts`.
 *
 * Commits for real, so each test deletes its workspace and owner afterwards.
 * Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { db, eq } from "@chatbotx.io/database/client"
import {
  contactModel,
  contactsToTagsModel,
  inboxModel,
  tagModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.hoisted(() => {
  process.env.DATABASE_POOL_MAX ??= "2"
})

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
const { insertImportedContactBatch } = await import(
  "../../src/contact/insert-imported-batch"
)

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)(
  "ContactToTag writers stamp tagsChangedAt",
  () => {
    const created: { workspaceId: string; userId: string }[] = []

    beforeEach(() => {
      vi.spyOn(tagSyncService, "enqueueAttach").mockResolvedValue(undefined)
      vi.spyOn(tagSyncService, "enqueueAttachMany").mockResolvedValue(undefined)
      vi.spyOn(tagSyncService, "enqueueDetach").mockResolvedValue(undefined)
      vi.spyOn(adsConversionService, "recordRuleOccurrences").mockResolvedValue(
        [],
      )
      vi.spyOn(adsConversionService, "enqueuePendingConversionEvents")
      vi.spyOn(contactService, "invalidate").mockResolvedValue(undefined)
    })

    afterEach(async () => {
      vi.restoreAllMocks()
      for (const { workspaceId, userId } of created.splice(0)) {
        await db
          .delete(workspaceModel)
          .where(eq(workspaceModel.id, workspaceId))
        await db.delete(userModel).where(eq(userModel.id, userId))
      }
    })

    /** A workspace with `contactCount` contacts and two tags (none linked yet). */
    const seed = async (contactCount = 1) => {
      const suffix = createId()
      const [owner] = await db
        .insert(userModel)
        .values({ email: `ctc-writers-${suffix}@example.test` })
        .returning({ id: userModel.id })
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name: `ctc-writers-${suffix}`, ownerId: owner.id })
        .returning({ id: workspaceModel.id })
      created.push({ workspaceId: workspace.id, userId: owner.id })
      const contacts = await db
        .insert(contactModel)
        .values(
          Array.from({ length: contactCount }, () => ({
            workspaceId: workspace.id,
          })),
        )
        .returning({ id: contactModel.id })
      const names = [`a-${suffix}`, `b-${suffix}`]
      const tags = await tagService.upsertByNames({
        workspaceId: workspace.id,
        names,
      })
      return {
        workspaceId: workspace.id,
        contactIds: contacts.map((contact) => contact.id),
        contactId: contacts[0].id,
        tagIds: tags.map((tag) => tag.id),
        tagId: tags[0].id,
        names,
      }
    }

    const link = async (contactId: string, tagIds: string[]) => {
      await db
        .insert(contactsToTagsModel)
        .values(tagIds.map((tagId) => ({ contactId, tagId })))
    }

    const stampOf = async (contactId: string): Promise<Date | null> => {
      const row = await db.query.contactModel.findFirst({
        where: { id: contactId },
        columns: { tagsChangedAt: true },
      })
      return row?.tagsChangedAt ?? null
    }

    const clearStamp = async (contactId: string) => {
      await db
        .update(contactModel)
        .set({ tagsChangedAt: null })
        .where(eq(contactModel.id, contactId))
    }

    test("replaceContactTagsByNames stamps when it links or unlinks, not when nothing changes", async () => {
      const s = await seed()

      await tagService.replaceContactTagsByNames({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        names: [s.names[0]],
      })
      expect(await stampOf(s.contactId)).not.toBeNull()

      await clearStamp(s.contactId)
      await tagService.replaceContactTagsByNames({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        names: [s.names[0]],
      })
      expect(await stampOf(s.contactId)).toBeNull()

      await tagService.replaceContactTagsByNames({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        names: [],
      })
      expect(await stampOf(s.contactId)).not.toBeNull()
    })

    test("attachByNamesToContacts stamps the newly linked contacts only", async () => {
      const s = await seed(2)
      const [fresh, alreadyTagged] = s.contactIds
      await link(alreadyTagged, [s.tagId])

      await tagService.attachByNamesToContacts({
        workspaceId: s.workspaceId,
        contactIds: s.contactIds,
        names: [s.names[0]],
      })

      expect(await stampOf(fresh)).not.toBeNull()
      expect(await stampOf(alreadyTagged)).toBeNull()
    })

    test("detachByNamesFromContacts stamps the unlinked contacts only", async () => {
      const s = await seed(2)
      const [tagged, notTagged] = s.contactIds
      await link(tagged, [s.tagId])

      await tagService.detachByNamesFromContacts({
        workspaceId: s.workspaceId,
        contactIds: s.contactIds,
        names: [s.names[0]],
      })

      expect(await stampOf(tagged)).not.toBeNull()
      expect(await stampOf(notTagged)).toBeNull()
    })

    test("attachToContact stamps a new link and not a repeated one", async () => {
      const s = await seed()

      await tagService.attachToContact({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        tagIds: [s.tagId],
      })
      expect(await stampOf(s.contactId)).not.toBeNull()

      await clearStamp(s.contactId)
      await tagService.attachToContact({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        tagIds: [s.tagId],
      })
      expect(await stampOf(s.contactId)).toBeNull()
    })

    test("bulkAttachToContacts stamps the newly linked contacts", async () => {
      const s = await seed(3)
      await link(s.contactIds[2], s.tagIds)

      await tagService.bulkAttachToContacts({
        workspaceId: s.workspaceId,
        contactIds: s.contactIds,
        tagIds: s.tagIds,
      })

      expect(await stampOf(s.contactIds[0])).not.toBeNull()
      expect(await stampOf(s.contactIds[1])).not.toBeNull()
      expect(await stampOf(s.contactIds[2])).toBeNull()
    })

    test("detachFromContact stamps only when a link was removed", async () => {
      const s = await seed()
      await tagService.detachFromContact({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        tagIds: [s.tagId],
      })
      expect(await stampOf(s.contactId)).toBeNull()

      await link(s.contactId, [s.tagId])
      await tagService.detachFromContact({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        tagIds: [s.tagId],
      })
      expect(await stampOf(s.contactId)).not.toBeNull()
    })

    test("detachAllFromContact stamps a contact that had tags", async () => {
      const s = await seed()
      await link(s.contactId, s.tagIds)

      expect(
        await tagService.detachAllFromContact({
          workspaceId: s.workspaceId,
          contactId: s.contactId,
        }),
      ).toBe(true)

      expect(await stampOf(s.contactId)).not.toBeNull()
    })

    test("detachAllFromContact leaves an untagged contact alone", async () => {
      const s = await seed()

      expect(
        await tagService.detachAllFromContact({
          workspaceId: s.workspaceId,
          contactId: s.contactId,
        }),
      ).toBe(false)

      expect(await stampOf(s.contactId)).toBeNull()
    })

    test("detachTagFromContactsUnscoped stamps the unlinked contacts only", async () => {
      const s = await seed(2)
      const [tagged, notTagged] = s.contactIds
      await link(tagged, [s.tagId])

      await tagService.detachTagFromContactsUnscoped({
        workspaceId: s.workspaceId,
        tagId: s.tagId,
        contactIds: s.contactIds,
      })

      expect(await stampOf(tagged)).not.toBeNull()
      expect(await stampOf(notTagged)).toBeNull()
    })

    test("attachExistingToContactForTrigger stamps a new link and not a repeated one", async () => {
      const s = await seed()

      await tagService.attachExistingToContactForTrigger({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        tagIds: [s.tagId],
      })
      expect(await stampOf(s.contactId)).not.toBeNull()

      await clearStamp(s.contactId)
      await tagService.attachExistingToContactForTrigger({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        tagIds: [s.tagId],
      })
      expect(await stampOf(s.contactId)).toBeNull()
    })

    test("detachFromContactForTrigger stamps only when a link was removed", async () => {
      const s = await seed()
      await tagService.detachFromContactForTrigger({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        tagIds: [s.tagId],
      })
      expect(await stampOf(s.contactId)).toBeNull()

      await link(s.contactId, [s.tagId])
      await tagService.detachFromContactForTrigger({
        workspaceId: s.workspaceId,
        contactId: s.contactId,
        tagIds: [s.tagId],
      })
      expect(await stampOf(s.contactId)).not.toBeNull()
    })

    describe("linkTagToContactsReturningNewUnscoped", () => {
      test("stamps the newly linked contacts (label sync, no occurrence)", async () => {
        const s = await seed(2)
        const [fresh, alreadyTagged] = s.contactIds
        await link(alreadyTagged, [s.tagId])

        const linked = await tagService.linkTagToContactsReturningNewUnscoped({
          workspaceId: s.workspaceId,
          tagId: s.tagId,
          contactIds: s.contactIds,
        })

        expect(linked.map((row) => row.contactId)).toEqual([fresh])
        expect(await stampOf(fresh)).not.toBeNull()
        expect(await stampOf(alreadyTagged)).toBeNull()
      })
    })

    test("hardDeleteSoftDeleted stamps a contact linked after the delete job paged, and leaves a live tag alone", async () => {
      const s = await seed(2)
      const [late, other] = s.contactIds
      const [liveTagId, deletedTagId] = s.tagIds
      await link(late, [deletedTagId])
      await link(other, [liveTagId])
      await db
        .update(tagModel)
        .set({ deletedAt: new Date() })
        .where(eq(tagModel.id, deletedTagId))

      // A live tag is never hard-deleted, so its links and stamps stay as they are.
      await tagService.hardDeleteSoftDeleted({
        workspaceId: s.workspaceId,
        tagId: liveTagId,
      })
      expect(await stampOf(other)).toBeNull()
      expect(
        await db.query.tagModel.findFirst({ where: { id: liveTagId } }),
      ).toBeDefined()

      await tagService.hardDeleteSoftDeleted({
        workspaceId: s.workspaceId,
        tagId: deletedTagId,
      })

      expect(await stampOf(late)).not.toBeNull()
      expect(await stampOf(other)).toBeNull()
      expect(
        await db.query.tagModel.findFirst({ where: { id: deletedTagId } }),
      ).toBeUndefined()
    })

    test("insertImportedContactBatch stamps the imported contacts when the import tags them", async () => {
      const s = await seed()
      const [inbox] = await db
        .insert(inboxModel)
        .values({
          channel: "instagram",
          name: "ctc-import",
          sourceId: `ctc-import-${createId()}`,
          workspaceId: s.workspaceId,
        })
        .returning({ id: inboxModel.id })
      const accepted = [createId(), createId()].map((contactId, index) => ({
        contactId,
        contactInboxId: createId(),
        row: {
          externalId: `ext-${createId()}-${index}`,
          customFields: [],
        },
      }))

      const withoutTag = await insertImportedContactBatch({
        workspaceId: s.workspaceId,
        inbox: { id: inbox.id, channel: "instagram" },
        accepted: [accepted[0]],
      })
      const withTag = await insertImportedContactBatch({
        workspaceId: s.workspaceId,
        inbox: { id: inbox.id, channel: "instagram" },
        accepted: [accepted[1]],
        tagId: s.tagId,
      })

      expect(withoutTag.inserted).toBe(1)
      expect(withTag.inserted).toBe(1)
      expect(await stampOf(accepted[0].contactId)).toBeNull()
      expect(await stampOf(accepted[1].contactId)).not.toBeNull()
    })
  },
)
