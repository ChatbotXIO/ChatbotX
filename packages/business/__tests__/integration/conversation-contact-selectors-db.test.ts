// @vitest-environment node

/**
 * Which conversation each "the contact's conversation" reader picks once a
 * contact can also hold review threads (`review:<id>` source): the NULL-source
 * DM, an email thread, a comment thread and a newer review thread, all on one
 * contact. Real PostgreSQL; skipped unless `DATABASE_URL` is reachable. Run with
 * `pnpm --filter @chatbotx.io/business test:db`.
 */

import { db, eq } from "@chatbotx.io/database/client"
import {
  contactInboxModel,
  contactModel,
  conversationModel,
  inboxModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { coexistImportService } from "../../src/coexist-import/service"
import { conversationService } from "../../src/conversation/service"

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

const databaseUrl = realDatabaseUrl()

const T0 = new Date("2026-10-18T09:00:00.000Z").getTime()
const at = (offsetSeconds: number): Date => new Date(T0 + offsetSeconds * 1000)

describe.skipIf(!databaseUrl)(
  "conversation selectors and review threads",
  () => {
    let workspaceId: string
    let ownerId: string
    let inboxId: string

    beforeAll(async () => {
      const [owner] = await db
        .insert(userModel)
        .values({
          email: `selectors-${Date.now()}-${Math.random()}@example.test`,
        })
        .returning({ id: userModel.id })
      ownerId = owner.id
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name: "selectors", ownerId })
        .returning({ id: workspaceModel.id })
      workspaceId = workspace.id
      const [inbox] = await db
        .insert(inboxModel)
        .values({
          workspaceId,
          name: "Telegram",
          channel: "telegram",
          sourceId: `selectors-${workspaceId}`,
        })
        .returning({ id: inboxModel.id })
      inboxId = inbox.id
    })

    afterAll(async () => {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, ownerId))
    })

    const newContact = async (): Promise<{
      contactId: string
      sourceId: string
    }> => {
      const [contact] = await db
        .insert(contactModel)
        .values({ workspaceId })
        .returning({ id: contactModel.id })
      const sourceId = `selectors-${contact.id}`
      await db.insert(contactInboxModel).values({
        contactId: contact.id,
        originalContactId: contact.id,
        inboxId,
        channel: "telegram",
        source: "telegram",
        sourceId,
      })
      return { contactId: contact.id, sourceId }
    }

    const addConversation = async (
      contactId: string,
      sourceId: string | null,
      activityOffset: number,
    ): Promise<string> => {
      const [conversation] = await db
        .insert(conversationModel)
        .values({
          workspaceId,
          contactId,
          sourceId,
          lastActivityAt: at(activityOffset),
          createdAt: at(activityOffset),
        })
        .returning({ id: conversationModel.id })
      return conversation.id
    }

    /** A NULL DM, an email thread, a comment thread and the newest, a review thread. */
    const contactWithEveryKind = async () => {
      const contact = await newContact()
      const dm = await addConversation(contact.contactId, null, 10)
      const email = await addConversation(
        contact.contactId,
        "email:<t@x.test>",
        20,
      )
      const comment = await addConversation(contact.contactId, "123_456", 30)
      const review = await addConversation(
        contact.contactId,
        "review:11640681410281472",
        40,
      )
      return { ...contact, dm, email, comment, review }
    }

    test("findByContactWithInboxes prefers the DM over a newer comment, email and review thread", async () => {
      const c = await contactWithEveryKind()

      const withReviews = await conversationService.findByContactWithInboxes({
        contactId: c.contactId,
        workspaceId,
        includeReviews: true,
      })

      expect(withReviews?.id).toBe(c.dm)
    })

    test("findByContactWithInboxes never returns a review thread when reviews are excluded", async () => {
      const reviewOnly = await newContact()
      await addConversation(
        reviewOnly.contactId,
        "review:11640681410281472",
        40,
      )
      const withComment = await newContact()
      const comment = await addConversation(
        withComment.contactId,
        "123_456",
        10,
      )
      await addConversation(
        withComment.contactId,
        "review:11640681410281472",
        40,
      )

      expect(
        await conversationService.findByContactWithInboxes({
          contactId: reviewOnly.contactId,
          workspaceId,
          includeReviews: false,
        }),
      ).toBeUndefined()
      expect(
        (
          await conversationService.findByContactWithInboxes({
            contactId: withComment.contactId,
            workspaceId,
            includeReviews: false,
          })
        )?.id,
      ).toBe(comment)
      expect(
        (
          await conversationService.findByContactWithInboxes({
            contactId: reviewOnly.contactId,
            workspaceId,
            includeReviews: true,
          })
        )?.sourceId,
      ).toBe("review:11640681410281472")
      // A newer review thread still ranks after a comment thread.
      expect(
        (
          await conversationService.findByContactWithInboxes({
            contactId: withComment.contactId,
            workspaceId,
            includeReviews: true,
          })
        )?.id,
      ).toBe(comment)
    })

    test("findLatestByContact, findLatestCreatedByContact and findAnyNonReviewByContact skip a newer review thread", async () => {
      const c = await contactWithEveryKind()

      expect(
        (
          await conversationService.findLatestByContact({
            contactId: c.contactId,
          })
        )?.id,
      ).toBe(c.comment)
      expect(
        (
          await conversationService.findLatestCreatedByContact({
            workspaceId,
            contactId: c.contactId,
          })
        )?.id,
      ).toBe(c.comment)
      const any = await conversationService.findAnyNonReviewByContact({
        contactId: c.contactId,
        workspaceId,
      })
      expect(any?.sourceId).not.toBe(c.review)
      expect(any?.sourceId?.startsWith("review:")).not.toBe(true)
    })

    test("findAnyNonReviewByContact answers nothing for a review-only contact", async () => {
      const reviewOnly = await newContact()
      await addConversation(
        reviewOnly.contactId,
        "review:11640681410281472",
        40,
      )

      expect(
        await conversationService.findAnyNonReviewByContact({
          contactId: reviewOnly.contactId,
          workspaceId,
        }),
      ).toBeUndefined()
    })

    test("resolveContactInboxForSend 404s for a review-only contact and resolves the DM otherwise", async () => {
      const reviewOnly = await newContact()
      await addConversation(
        reviewOnly.contactId,
        "review:11640681410281472",
        40,
      )
      const c = await contactWithEveryKind()

      await expect(
        conversationService.resolveContactInboxForSend({
          contactId: reviewOnly.contactId,
          workspaceId,
        }),
      ).rejects.toMatchObject({ code: "notFound" })
      expect(
        (
          await conversationService.resolveContactInboxForSend({
            contactId: c.contactId,
            workspaceId,
          })
        ).conversation.id,
      ).toBe(c.dm)
    })

    test("coexist import links an existing contact to its DM, never to a review thread", async () => {
      const c = await contactWithEveryKind()

      const links = await coexistImportService.listContactLinksBySourceIds({
        inboxId,
        sourceIds: [c.sourceId],
      })
      expect(links.map((link) => link.conversationId)).toEqual([c.dm])

      const resolved = await coexistImportService.resolveOrCreateContactLinks({
        captureProfileSnapshot: false,
        workspaceId,
        inboxId,
        inboxChannel: "telegram",
        dedup: new Map([[c.sourceId, { sourceId: c.sourceId }]]),
        sourceIds: [c.sourceId],
        sourceUserIds: [],
      })
      expect(resolved.contactInboxIds.get(c.sourceId)?.conversationId).toBe(
        c.dm,
      )
    })

    test("coexist import links no conversation for a contact that has only a review thread", async () => {
      const reviewOnly = await newContact()
      await addConversation(
        reviewOnly.contactId,
        "review:11640681410281472",
        40,
      )

      const links = await coexistImportService.listContactLinksBySourceIds({
        inboxId,
        sourceIds: [reviewOnly.sourceId],
      })
      expect(links.map((link) => link.conversationId)).toEqual([null])
    })

    test("coexist import race recovery (a scoped user id owned under another sourceId) resolves the winner's DM, never its newer review thread", async () => {
      const c = await contactWithEveryKind()
      const scopedUserId = `scoped-${c.contactId}`
      await db
        .update(contactInboxModel)
        .set({ sourceUserId: scopedUserId })
        .where(eq(contactInboxModel.contactId, c.contactId))
      const aliasSourceId = `alias-${c.contactId}`

      const resolved = await coexistImportService.resolveOrCreateContactLinks({
        captureProfileSnapshot: false,
        workspaceId,
        inboxId,
        inboxChannel: "telegram",
        dedup: new Map([
          [
            aliasSourceId,
            { sourceId: aliasSourceId, sourceUserId: scopedUserId },
          ],
        ]),
        sourceIds: [aliasSourceId],
        sourceUserIds: [],
      })

      expect(resolved.contactInboxIds.get(aliasSourceId)?.conversationId).toBe(
        c.dm,
      )
    })

    test("coexist import heals a contact that has only a review thread with a DM of its own", async () => {
      const reviewOnly = await newContact()
      const review = await addConversation(
        reviewOnly.contactId,
        "review:11640681410281472",
        40,
      )

      const resolved = await coexistImportService.resolveOrCreateContactLinks({
        captureProfileSnapshot: false,
        workspaceId,
        inboxId,
        inboxChannel: "telegram",
        dedup: new Map([
          [reviewOnly.sourceId, { sourceId: reviewOnly.sourceId }],
        ]),
        sourceIds: [reviewOnly.sourceId],
        sourceUserIds: [],
      })

      const conversationId = resolved.contactInboxIds.get(
        reviewOnly.sourceId,
      )?.conversationId
      expect(conversationId).toBeTruthy()
      expect(conversationId).not.toBe(review)
    })
  },
)
