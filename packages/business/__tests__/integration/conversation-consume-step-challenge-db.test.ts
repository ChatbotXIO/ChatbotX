// @vitest-environment node

/**
 * `conversationService.consumeStepChallenge` against real PostgreSQL: the
 * compare-and-clear a typed reply uses when the pending question's flow, node
 * or step is gone. It must clear exactly that question, with or without a
 * `challengeId`, and never a newer one or another workspace's.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business test:db`.
 */

import { db, eq } from "@chatbotx.io/database/client"
import type {
  ConversationAttributes,
  ConversationStepChallenge,
} from "@chatbotx.io/database/partials"
import {
  contactModel,
  conversationModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/event-bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/event-bus")>()),
  emit: vi.fn(),
}))

const { conversationService } = await import("../../src/conversation/service")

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

const questionnaireChallenge: ConversationStepChallenge = {
  type: "step",
  data: {
    flowId: "flow-1",
    nodeId: "node-1",
    stepId: "step-1",
    attempts: 1,
    lastAttemptAt: new Date("2026-12-01T00:00:00.000Z"),
  },
}

const getUserDataChallenge: ConversationStepChallenge = {
  type: "step",
  data: {
    ...questionnaireChallenge.data,
    flowVersionId: "version-1",
    startedAt: new Date("2026-12-01T00:00:00.000Z"),
    challengeId: "challenge-1",
  },
}

describe.skipIf(!databaseUrl)(
  "conversationService.consumeStepChallenge",
  () => {
    let workspaceId: string
    let otherWorkspaceId: string
    const ownerIds: string[] = []

    const newWorkspace = async (name: string): Promise<string> => {
      const [owner] = await db
        .insert(userModel)
        .values({
          email: `${name}-${Date.now()}-${Math.random()}@example.test`,
        })
        .returning({ id: userModel.id })
      ownerIds.push(owner.id)
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name, ownerId: owner.id })
        .returning({ id: workspaceModel.id })
      return workspace.id
    }

    /** A conversation whose pending question is `challenge`, stored as JSON. */
    const newConversation = async (
      challenge: NonNullable<ConversationAttributes["challenge"]>,
    ): Promise<string> => {
      const [contact] = await db
        .insert(contactModel)
        .values({ workspaceId })
        .returning({ id: contactModel.id })
      const [conversation] = await db
        .insert(conversationModel)
        .values({
          workspaceId,
          contactId: contact.id,
          additionalAttributes: JSON.parse(
            JSON.stringify({ language: "vi", challenge }),
          ),
        })
        .returning({ id: conversationModel.id })
      return conversation.id
    }

    const readAttributes = async (id: string) => {
      const row = await db.query.conversationModel.findFirst({
        where: { id },
        columns: { additionalAttributes: true },
      })
      return row?.additionalAttributes as ConversationAttributes | undefined
    }

    const consume = (
      conversationId: string,
      challenge: ConversationStepChallenge,
      workspace = workspaceId,
    ) =>
      conversationService.consumeStepChallenge({
        workspaceId: workspace,
        conversationId,
        challenge,
      })

    beforeAll(async () => {
      workspaceId = await newWorkspace("consume-step")
      otherWorkspaceId = await newWorkspace("consume-step-other")
    })

    afterAll(async () => {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db
        .delete(workspaceModel)
        .where(eq(workspaceModel.id, otherWorkspaceId))
      for (const id of ownerIds) {
        await db.delete(userModel).where(eq(userModel.id, id))
      }
    })

    test("clears a question without an id, keeps the other attributes, and clears it once", async () => {
      const id = await newConversation(questionnaireChallenge)

      await expect(consume(id, questionnaireChallenge)).resolves.toBe(true)
      const attributes = await readAttributes(id)
      expect(attributes?.challenge).toBeUndefined()
      expect(attributes).toMatchObject({ language: "vi" })

      await expect(consume(id, questionnaireChallenge)).resolves.toBe(false)
    })

    test("clears a question with an id on its id", async () => {
      const id = await newConversation(getUserDataChallenge)

      await expect(consume(id, getUserDataChallenge)).resolves.toBe(true)
      expect((await readAttributes(id))?.challenge).toBeUndefined()
    })

    test.each([
      ["another step", { stepId: "step-2" }],
      ["another node", { nodeId: "node-2" }],
      ["another flow", { flowId: "flow-2" }],
      ["a pinned flow version", { flowVersionId: "version-1" }],
      ["a question id", { challengeId: "challenge-2" }],
      [
        "the same step asked again",
        { attempts: 2, lastAttemptAt: new Date("2026-12-01T00:05:00.000Z") },
      ],
    ])("leaves a newer question on %s in place", async (_name, change) => {
      const newer: ConversationStepChallenge = {
        type: "step",
        data: { ...questionnaireChallenge.data, ...change },
      }
      const id = await newConversation(newer)

      await expect(consume(id, questionnaireChallenge)).resolves.toBe(false)
      expect((await readAttributes(id))?.challenge).toEqual(
        JSON.parse(JSON.stringify(newer)),
      )
    })

    test("leaves a question asked again with a new id in place", async () => {
      const id = await newConversation({
        type: "step",
        data: { ...getUserDataChallenge.data, challengeId: "challenge-2" },
      })

      await expect(consume(id, getUserDataChallenge)).resolves.toBe(false)
      expect((await readAttributes(id))?.challenge).toBeDefined()
    })

    test("leaves a quick-reply challenge in place", async () => {
      const id = await newConversation({
        type: "quickReply",
        data: {
          flowId: "flow-1",
          nodeId: "node-1",
          attempts: 0,
          maxRetries: 1,
          sentAt: new Date("2026-12-01T00:00:00.000Z"),
        },
      })

      await expect(consume(id, questionnaireChallenge)).resolves.toBe(false)
      expect((await readAttributes(id))?.challenge?.type).toBe("quickReply")
    })

    test("writes nothing for another workspace's id", async () => {
      const id = await newConversation(questionnaireChallenge)

      await expect(
        consume(id, questionnaireChallenge, otherWorkspaceId),
      ).resolves.toBe(false)
      expect((await readAttributes(id))?.challenge).toBeDefined()
    })
  },
)
