import { db } from "@chatbotx.io/database/client"
import {
  attachmentModel,
  conversationMessageFloorModel,
  messageModel,
} from "@chatbotx.io/database/schema"
import type { MessageCleanupModel } from "@chatbotx.io/database/types"
import { afterEach, describe, expect, test, vi } from "vitest"
import { messageService } from "../src/message/service"
import { messageCleanupService } from "../src/message-cleanup"

const row = {
  id: "cleanup-1",
  workspaceId: "ws-1",
  contactInboxId: "ci-1",
  conversationIds: ["conv-1", "conv-2"],
  deletedAt: new Date("2026-12-01T00:00:00Z"),
  createdAt: new Date("2026-12-01T00:00:00Z"),
  attempts: 0,
} as unknown as MessageCleanupModel

describe("messageCleanupService.processPending floors", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test("purges messages and attachments by conversation and never deletes floors (only workspace purge does), then erases the contact inbox on every database", async () => {
    const deletedFrom: unknown[] = []
    const claimTx = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: () => ({ for: () => Promise.resolve([row]) }),
            }),
          }),
        }),
      }),
      update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
    }
    const batchTx = {
      execute: () => Promise.resolve(),
      select: () => ({ from: () => ({ where: () => Promise.resolve([]) }) }),
      delete: (model: unknown) => {
        deletedFrom.push(model)
        return { where: () => Promise.resolve() }
      },
    }
    let transactions = 0
    vi.spyOn(db, "transaction").mockImplementation(((
      callback: (tx: unknown) => Promise<unknown>,
    ) => callback(transactions++ === 0 ? claimTx : batchTx)) as never)
    vi.spyOn(db, "update").mockReturnValue({
      set: () => ({ where: () => Promise.resolve() }),
    } as never)
    const hardDelete = vi
      .spyOn(messageService, "hardDeleteAllByContactInbox")
      .mockResolvedValue({ attachmentPaths: [] })

    const result = await messageCleanupService.processPending()

    expect(result).toEqual({ processed: 1, failed: 0 })
    expect(deletedFrom).toEqual([messageModel, attachmentModel])
    expect(deletedFrom).not.toContain(conversationMessageFloorModel)
    expect(hardDelete).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationIds: ["conv-1", "conv-2"],
        workspaceId: "ws-1",
      }),
    )
  })
})
