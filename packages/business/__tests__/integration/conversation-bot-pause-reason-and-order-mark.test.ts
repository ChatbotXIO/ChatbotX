// @vitest-environment node

/**
 * `botPauseReason` writes (`updateBotEnabled`, `handOffIfBotEnabled`) and the
 * `orderMarkedAt` guarded transition (`setOrderMark`) run as real UPDATEs on
 * `Conversation`, so the CASE expressions and guards are checked by Postgres.
 * The fixture is committed and deleted again in `afterAll`.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business test:db`.
 */

import { db, eq } from "@chatbotx.io/database/client"
import type { ConversationBotPauseReason } from "@chatbotx.io/database/partials"
import { setOrderMark } from "@chatbotx.io/database/repositories"
import {
  contactModel,
  conversationModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import type { BotPauseDuration } from "@chatbotx.io/utils/conversation"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { conversationService } from "../../src/conversation/service"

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

describe.skipIf(!databaseUrl)(
  "conversation bot pause reason and order mark",
  () => {
    let workspaceId: string
    let otherWorkspaceId: string
    let ownerId: string

    const newConversation = async (
      values: Partial<typeof conversationModel.$inferInsert> = {},
      inWorkspaceId?: string,
    ): Promise<string> => {
      const ws = inWorkspaceId ?? workspaceId
      const [contact] = await db
        .insert(contactModel)
        .values({ workspaceId: ws })
        .returning({ id: contactModel.id })
      const [conversation] = await db
        .insert(conversationModel)
        .values({ workspaceId: ws, contactId: contact.id, ...values })
        .returning({ id: conversationModel.id })
      return conversation.id
    }

    const readBot = async (id: string) => {
      const row = await db.query.conversationModel.findFirst({
        where: { id },
        columns: { botEnabled: true, botPauseReason: true, botResumeAt: true },
      })
      return row
    }

    const pause = (id: string, botPauseReason: ConversationBotPauseReason) =>
      conversationService.updateBotEnabled({
        workspaceId,
        ids: [id],
        botEnabled: false,
        botPauseReason,
      })

    beforeAll(async () => {
      const [owner] = await db
        .insert(userModel)
        .values({ email: `bpr-${Date.now()}-${Math.random()}@example.test` })
        .returning({ id: userModel.id })
      ownerId = owner.id
      const [workspace, other] = await db
        .insert(workspaceModel)
        .values([
          { name: "bpr", ownerId },
          { name: "bpr-other", ownerId },
        ])
        .returning({ id: workspaceModel.id })
      workspaceId = workspace.id
      otherWorkspaceId = other.id
    })

    afterAll(async () => {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db
        .delete(workspaceModel)
        .where(eq(workspaceModel.id, otherWorkspaceId))
      await db.delete(userModel).where(eq(userModel.id, ownerId))
    })

    describe("botPauseReason", () => {
      test("a pause on an active bot records the reason", async () => {
        const id = await newConversation()

        await pause(id, "memberReply")

        expect(await readBot(id)).toMatchObject({
          botEnabled: false,
          botPauseReason: "memberReply",
        })
      })

      test("a pause on an already paused row keeps the existing reason", async () => {
        const id = await newConversation()

        await pause(id, "aiHandoff")
        await pause(id, "memberReply")

        expect((await readBot(id))?.botPauseReason).toBe("aiHandoff")
      })

      test("a pause on a row paused indefinitely keeps its reason", async () => {
        const id = await newConversation({
          botEnabled: false,
          botPauseReason: "aiHandoff",
          botResumeAt: null,
        })

        await pause(id, "memberReply")

        expect((await readBot(id))?.botPauseReason).toBe("aiHandoff")
      })

      test("a pause on a legacy paused row without a reason leaves it unknown", async () => {
        const id = await newConversation({
          botEnabled: false,
          botResumeAt: new Date(Date.now() + 3_600_000),
        })

        await pause(id, "manual")

        expect((await readBot(id))?.botPauseReason).toBeNull()
      })

      test("a pause whose resume time has passed takes the new reason", async () => {
        const id = await newConversation({
          botEnabled: false,
          botPauseReason: "trigger",
          botResumeAt: new Date(Date.now() - 1000),
        })

        await pause(id, "flow")

        expect((await readBot(id))?.botPauseReason).toBe("flow")
      })

      test("enabling the bot clears the reason, so the next pause records its own", async () => {
        const id = await newConversation()
        await pause(id, "trigger")

        await conversationService.updateBotEnabled({
          workspaceId,
          ids: [id],
          botEnabled: true,
          botResumeAt: null,
        })
        expect(await readBot(id)).toMatchObject({
          botEnabled: true,
          botPauseReason: null,
        })

        await pause(id, "manual")
        expect((await readBot(id))?.botPauseReason).toBe("manual")
      })

      test("auto-resume (ensureActive) clears the reason", async () => {
        const id = await newConversation({
          botEnabled: false,
          botPauseReason: "memberReply",
          botResumeAt: new Date(Date.now() - 1000),
        })
        const conversation = await db.query.conversationModel.findFirst({
          where: { id },
        })
        if (!conversation) {
          throw new Error("fixture missing")
        }

        expect(await conversationService.ensureActive(conversation)).toBe(true)

        expect(await readBot(id)).toMatchObject({
          botEnabled: true,
          botPauseReason: null,
        })
      })

      test("handOffIfBotEnabled records the reason once and a repeat changes nothing", async () => {
        const id = await newConversation()

        const first = await conversationService.handOffIfBotEnabled({
          workspaceId,
          conversationId: id,
          botPauseReason: "threadControl",
        })
        const second = await conversationService.handOffIfBotEnabled({
          workspaceId,
          conversationId: id,
          botPauseReason: "aiHandoff",
        })

        expect([first, second]).toEqual([true, false])
        expect((await readBot(id))?.botPauseReason).toBe("threadControl")
      })

      test("a pause for another workspace changes nothing", async () => {
        const id = await newConversation()

        await conversationService.updateBotEnabled({
          workspaceId: otherWorkspaceId,
          ids: [id],
          botEnabled: false,
          botPauseReason: "manual",
        })

        expect(await readBot(id)).toMatchObject({
          botEnabled: true,
          botPauseReason: null,
        })
      })
    })

    describe("bot pause duration", () => {
      const HOUR = 3_600_000
      const DAY = 24 * HOUR
      const TOLERANCE_MS = 60_000

      const pauseFor = (id: string, botPauseDuration?: BotPauseDuration) =>
        conversationService.updateBotEnabled({
          workspaceId,
          ids: [id],
          botEnabled: false,
          botPauseReason: "manual",
          botPauseDuration,
        })

      const expectResumeIn = async (id: string, ms: number) => {
        const resumeAt = (await readBot(id))?.botResumeAt
        expect(resumeAt).toBeInstanceOf(Date)
        expect(
          Math.abs((resumeAt?.getTime() ?? 0) - (Date.now() + ms)),
        ).toBeLessThan(TOLERANCE_MS)
      }

      test("no duration on a running bot pauses for 24 hours", async () => {
        const id = await newConversation()

        await pauseFor(id)

        await expectResumeIn(id, DAY)
      })

      test.each([
        [{ unit: "minutes", amount: 30 }, HOUR / 2],
        [{ unit: "hours", amount: 3 }, 3 * HOUR],
        [{ unit: "days", amount: 7 }, 7 * DAY],
      ] as const)("explicit %j pauses for exactly that long", async (duration, ms) => {
        const id = await newConversation()

        await pauseFor(id, duration)

        await expectResumeIn(id, ms)
      })

      test("forever pauses with no resume time", async () => {
        const id = await newConversation()

        await pauseFor(id, { unit: "forever" })

        expect(await readBot(id)).toMatchObject({
          botEnabled: false,
          botResumeAt: null,
        })
      })

      test("no duration on a legacy row off with no reason pauses for 24 hours", async () => {
        // Rows from before pause reasons existed: off, no resume time, no
        // reason. Nobody chose "forever" for them.
        const id = await newConversation({
          botEnabled: false,
          botResumeAt: null,
        })

        await pauseFor(id)

        await expectResumeIn(id, DAY)
      })

      test("forever chosen on a legacy row records a reason, so it stays forever", async () => {
        const id = await newConversation({
          botEnabled: false,
          botResumeAt: null,
        })

        await pauseFor(id, { unit: "forever" })
        await pauseFor(id)

        expect(await readBot(id)).toMatchObject({
          botEnabled: false,
          botResumeAt: null,
          botPauseReason: "manual",
        })
      })

      test("no duration never shortens a pause that is forever", async () => {
        const id = await newConversation({
          botEnabled: false,
          botPauseReason: "manual",
          botResumeAt: null,
        })

        await pauseFor(id)

        expect(await readBot(id)).toMatchObject({
          botEnabled: false,
          botResumeAt: null,
        })
      })

      test("no duration keeps a pause that ends later than 24 hours", async () => {
        const later = new Date(Date.now() + 5 * DAY)
        const id = await newConversation({
          botEnabled: false,
          botPauseReason: "manual",
          botResumeAt: later,
        })

        await pauseFor(id)

        expect((await readBot(id))?.botResumeAt?.getTime()).toBe(
          later.getTime(),
        )
      })

      test("no duration extends a pause that ends sooner than 24 hours", async () => {
        const id = await newConversation({
          botEnabled: false,
          botPauseReason: "manual",
          botResumeAt: new Date(Date.now() + HOUR),
        })

        await pauseFor(id)

        await expectResumeIn(id, DAY)
      })

      test("no duration on a lapsed pause starts a new 24 hours", async () => {
        const id = await newConversation({
          botEnabled: false,
          botPauseReason: "manual",
          botResumeAt: new Date(Date.now() - HOUR),
        })

        await pauseFor(id)

        await expectResumeIn(id, DAY)
      })

      test("an explicit duration overrides a pause that is forever", async () => {
        const id = await newConversation({
          botEnabled: false,
          botPauseReason: "manual",
          botResumeAt: null,
        })

        await pauseFor(id, { unit: "hours", amount: 1 })

        await expectResumeIn(id, HOUR)
      })

      test("handOffIfBotEnabled pauses for the given duration", async () => {
        const id = await newConversation()

        const handedOff = await conversationService.handOffIfBotEnabled({
          workspaceId,
          conversationId: id,
          botPauseReason: "aiHandoff",
          botPauseDuration: { unit: "hours", amount: 2 },
        })

        expect(handedOff).toBe(true)
        await expectResumeIn(id, 2 * HOUR)
      })

      test("setBotEnabledByIds pauses for the given duration", async () => {
        const id = await newConversation()

        await conversationService.setBotEnabledByIds({
          workspaceId,
          ids: [id],
          triggerContext: {
            triggerSource: "test",
            triggerHandler: "test",
            triggerType: "test",
          },
          botEnabled: false,
          botPauseReason: "manual",
          botPauseDuration: { unit: "days", amount: 2 },
        })

        await expectResumeIn(id, 2 * DAY)
      })

      test("setBotEnabledByIds returns the saved state: a default pause keeps a forever one", async () => {
        const id = await newConversation({
          botEnabled: false,
          botPauseReason: "manual",
          botResumeAt: null,
        })

        const states = await conversationService.setBotEnabledByIds({
          workspaceId,
          ids: [id],
          triggerContext: {
            triggerSource: "test",
            triggerHandler: "test",
            triggerType: "test",
          },
          botEnabled: false,
          botPauseReason: "memberReply",
        })

        expect(states).toEqual([{ id, botEnabled: false, botResumeAt: null }])
      })
    })

    describe("setOrderMark", () => {
      const commentSource = "post-1:comment-1"

      const readMark = async (id: string) =>
        (
          await db.query.conversationModel.findFirst({
            where: { id },
            columns: { orderMarkedAt: true },
          })
        )?.orderMarkedAt ?? null

      const mark = (id: string, marked: boolean, ws?: string) =>
        setOrderMark({
          workspaceId: ws ?? workspaceId,
          conversationId: id,
          marked,
        })

      test("marks a comment conversation once and keeps the first instant", async () => {
        const id = await newConversation({ sourceId: commentSource })

        expect(await mark(id, true)).toBe(true)
        const first = await readMark(id)
        expect(first).not.toBeNull()

        expect(await mark(id, true)).toBe(false)
        expect((await readMark(id))?.getTime()).toBe(first?.getTime())
      })

      test("unmarks only a marked conversation", async () => {
        const id = await newConversation({ sourceId: commentSource })
        expect(await mark(id, false)).toBe(false)

        await mark(id, true)
        expect(await mark(id, false)).toBe(true)
        expect(await readMark(id)).toBeNull()
        expect(await mark(id, false)).toBe(false)
      })

      test("two concurrent marks change the row exactly once", async () => {
        const id = await newConversation({ sourceId: commentSource })

        const results = await Promise.all([mark(id, true), mark(id, true)])

        expect(results.filter(Boolean)).toHaveLength(1)
      })

      test("never marks a direct or email conversation", async () => {
        const dm = await newConversation()
        const email = await newConversation({ sourceId: "email:thread-1" })

        expect(await mark(dm, true)).toBe(false)
        expect(await mark(email, true)).toBe(false)
        expect(await readMark(dm)).toBeNull()
        expect(await readMark(email)).toBeNull()
      })

      test("never marks a conversation of another workspace", async () => {
        const id = await newConversation({ sourceId: commentSource })

        expect(await mark(id, true, otherWorkspaceId)).toBe(false)
        expect(await readMark(id)).toBeNull()
      })
    })

    describe("applyOrderMark", () => {
      const apply = (id: string, sourceId: string | null, marked: boolean) =>
        conversationService.applyOrderMark({
          workspaceId,
          conversation: { id, sourceId },
          marked,
        })

      test("answers the state the comment conversation holds, repeating a call changes nothing", async () => {
        const sourceId = "post-1:comment-2"
        const id = await newConversation({ sourceId })

        const first = await apply(id, sourceId, true)
        const again = await apply(id, sourceId, true)

        expect(first.orderMarkedAt).toBeInstanceOf(Date)
        expect(again.orderMarkedAt?.getTime()).toBe(
          first.orderMarkedAt?.getTime(),
        )
        expect((await apply(id, sourceId, false)).orderMarkedAt).toBeNull()
        expect((await apply(id, sourceId, false)).orderMarkedAt).toBeNull()
      })

      test("refuses a direct, email or review conversation with orderMarkNotSupported", async () => {
        const dm = await newConversation()
        const email = await newConversation({ sourceId: "email:thread-2" })
        const review = await newConversation({
          sourceId: "review:11640681410281472",
        })

        await expect(
          apply(review, "review:11640681410281472", true),
        ).rejects.toMatchObject({
          code: "orderMarkNotSupported",
          httpStatusCode: 422,
        })

        await expect(apply(dm, null, true)).rejects.toMatchObject({
          code: "orderMarkNotSupported",
          httpStatusCode: 422,
        })
        await expect(
          apply(email, "email:thread-2", false),
        ).rejects.toMatchObject({ code: "orderMarkNotSupported" })
      })
    })
  },
)
