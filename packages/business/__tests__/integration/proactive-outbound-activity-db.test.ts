// @vitest-environment node

/**
 * A broadcast or sequence message is a proactive bot send: it records the
 * conversation's activity like any bot reply (so the inbox time, the
 * recent-activity order and the "updated" date filter see it) while leaving
 * the waiting-for-human-reply window open. The fixture is committed and
 * deleted again in `afterAll` (workspace deletion cascades to contact,
 * contact inbox and conversation).
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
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

const { conversationService } = await import("../../src/conversation/service")
const { listInboxPage } = await import("../../src/conversation/inbox-list")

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

const T0 = new Date("2026-10-18T09:00:00.000Z")
const at = (offsetSeconds: number): Date =>
  new Date(T0.getTime() + offsetSeconds * 1000)

describe.skipIf(!databaseUrl)(
  "proactive outbound sends record activity",
  () => {
    let workspaceId: string
    let ownerId: string
    let inboxId: string

    const newConversation = async (): Promise<{
      id: string
      contactId: string
      contactInboxId: string
    }> => {
      const [contact] = await db
        .insert(contactModel)
        .values({ workspaceId })
        .returning({ id: contactModel.id })
      const [contactInbox] = await db
        .insert(contactInboxModel)
        .values({
          contactId: contact.id,
          originalContactId: contact.id,
          inboxId,
          channel: "telegram",
          source: "telegram",
          sourceId: `poa-${contact.id}`,
        })
        .returning({ id: contactInboxModel.id })
      const [conversation] = await db
        .insert(conversationModel)
        .values({ workspaceId, contactId: contact.id })
        .returning({ id: conversationModel.id })
      return {
        id: conversation.id,
        contactId: contact.id,
        contactInboxId: contactInbox.id,
      }
    }

    const contactMessage = async (
      conversation: Awaited<ReturnType<typeof newConversation>>,
      when: Date,
    ) =>
      await conversationService.recordInboundActivity({
        workspaceId,
        conversationId: conversation.id,
        contactInboxId: conversation.contactInboxId,
        contactId: conversation.contactId,
        tracking: {},
        at: when,
        contactRepliedAt: when,
      })

    const proactiveMessage = async (
      conversation: Awaited<ReturnType<typeof newConversation>>,
      when: Date,
    ) =>
      await conversationService.recordOutboundMessageActivity({
        workspaceId,
        conversationId: conversation.id,
        contactInboxId: conversation.contactInboxId,
        contactId: conversation.contactId,
        at: when,
        closeHumanReplyWindow: false,
      })

    const proactiveFlowStep = async (
      conversation: Awaited<ReturnType<typeof newConversation>>,
      when: Date,
    ) =>
      await conversationService.recordOutboundFlowStep({
        workspaceId,
        conversationId: conversation.id,
        contactInboxId: conversation.contactInboxId,
        contactId: conversation.contactId,
        at: when,
        closeHumanReplyWindow: false,
        lastStep: null,
        currentStep: "step-1",
      })

    const readState = async (id: string) => {
      const row = await db.query.conversationModel.findFirst({
        where: { id },
        columns: {
          lastActivityAt: true,
          awaitingHumanReplySince: true,
          currentStep: true,
        },
      })
      return {
        lastActivityAt: row?.lastActivityAt?.getTime() ?? null,
        waitingSince: row?.awaitingHumanReplySince?.getTime() ?? null,
        currentStep: row?.currentStep ?? null,
      }
    }

    const updatedBetween = async (from: Date, to: Date): Promise<string[]> => {
      const page = await listInboxPage({
        workspaceId,
        filters: { dateField: "updated", from, to },
        cursor: null,
        access: { includeEmailAndPhone: true },
        limit: 100,
        with: {},
      })
      return page.rows.map((row) => row.id)
    }

    beforeAll(async () => {
      const [owner] = await db
        .insert(userModel)
        .values({ email: `poa-${Date.now()}-${Math.random()}@example.test` })
        .returning({ id: userModel.id })
      ownerId = owner.id
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name: "poa", ownerId })
        .returning({ id: workspaceModel.id })
      workspaceId = workspace.id
      const [inbox] = await db
        .insert(inboxModel)
        .values({
          workspaceId,
          name: "Telegram",
          channel: "telegram",
          sourceId: `poa-${workspaceId}`,
        })
        .returning({ id: inboxModel.id })
      inboxId = inbox.id
    })

    afterAll(async () => {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, ownerId))
    })

    test("a proactive message advances the activity time and keeps the waiting window open", async () => {
      const conversation = await newConversation()
      await contactMessage(conversation, at(100))

      await proactiveMessage(conversation, at(300))

      expect(await readState(conversation.id)).toMatchObject({
        lastActivityAt: at(300).getTime(),
        waitingSince: at(100).getTime(),
      })
    })

    test("a proactive flow step advances the activity time with its step state", async () => {
      const conversation = await newConversation()
      await contactMessage(conversation, at(100))

      await proactiveFlowStep(conversation, at(300))

      expect(await readState(conversation.id)).toEqual({
        lastActivityAt: at(300).getTime(),
        waitingSince: at(100).getTime(),
        currentStep: "step-1",
      })
    })

    test("a delayed older send never moves the activity time back", async () => {
      const conversation = await newConversation()
      await proactiveMessage(conversation, at(500))

      await proactiveMessage(conversation, at(200))

      expect((await readState(conversation.id)).lastActivityAt).toBe(
        at(500).getTime(),
      )
    })

    test("the updated date filter finds the conversation by its proactive send", async () => {
      const conversation = await newConversation()
      await contactMessage(conversation, at(100))
      await proactiveMessage(conversation, at(1000))

      expect(await updatedBetween(at(1000), at(1001))).toContain(
        conversation.id,
      )
      expect(await updatedBetween(at(100), at(101))).not.toContain(
        conversation.id,
      )
    })
  },
)
