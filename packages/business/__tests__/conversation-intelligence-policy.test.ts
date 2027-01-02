import type { MessageModel } from "@chatbotx.io/database/types"
import { describe, expect, test } from "vitest"
import {
  acceptanceOf,
  boundedContext,
  CI_SENDER_ROLES,
  eligibleMessage,
  normalizeIntents,
} from "../src/conversation-intelligence/policy"

const message = (patch: Partial<MessageModel> = {}): MessageModel => ({
  id: "1",
  workspaceId: "2",
  conversationId: "3",
  contactInboxId: "4",
  text: "Where is my order?",
  messageType: "incoming",
  contentType: "text",
  senderType: "contact",
  senderId: "5",
  sourceId: "source",
  type: "message",
  createdAt: new Date("2026-12-27T01:00:00Z"),
  updatedAt: new Date("2026-12-27T01:00:00Z"),
  deletedAt: null,
  sendError: null,
  parentId: null,
  attributes: null,
  contentAttributes: {
    _conversationIntelligence: {
      acceptedAt: "2026-12-27T01:00:00Z",
      sourceSentAt: null,
      origin: "live",
    },
  },
  ...patch,
})

describe("conversation intelligence source contract", () => {
  test.each([
    { text: " " },
    { type: "comment" },
    { deletedAt: new Date() },
    { sendError: "failure" },
    { messageType: "activity" },
  ] as Partial<MessageModel>[])("rejects non-customer-visible content %j", (patch) => {
    expect(eligibleMessage(message(patch))).toBe(false)
  })
  test("accepts a live incoming text and an accepted outgoing bot caption", () => {
    expect(eligibleMessage(message())).toBe(true)
    expect(
      eligibleMessage(message({ senderType: "bot", messageType: "outgoing" })),
    ).toBe(true)
  })
  test("does not infer an activation for old rows or imported messages", () => {
    const boundary = new Date("2026-12-27T00:59:00Z")
    const now = new Date("2026-12-27T01:00:00Z")
    expect(
      acceptanceOf(message({ contentAttributes: null }), boundary, now),
    ).toBeNull()
    expect(acceptanceOf(message(), boundary, now)).not.toBeNull()
    for (const origin of ["import", "replay"]) {
      expect(
        acceptanceOf(
          message({
            contentAttributes: {
              _conversationIntelligence: {
                acceptedAt: now.toISOString(),
                sourceSentAt: null,
                origin,
              },
            },
          }),
          boundary,
          now,
        ),
      ).toBeNull()
    }
    expect(
      acceptanceOf(message(), new Date("2026-12-27T01:01:00Z"), now),
    ).toBeNull()
  })
  test("rejects pre-activation source time and far-future clocks", () => {
    const boundary = new Date("2026-12-27T00:59:00Z")
    const now = new Date("2026-12-27T01:00:00Z")
    for (const sourceSentAt of [
      "2026-12-27T00:00:00Z",
      "2026-12-27T02:00:00Z",
    ]) {
      expect(
        acceptanceOf(
          message({
            contentAttributes: {
              _conversationIntelligence: {
                acceptedAt: now.toISOString(),
                sourceSentAt,
                origin: "live",
              },
            },
          }),
          boundary,
          now,
        ),
      ).toBeNull()
    }
  })
  test("keeps custom text and deduplicates normalized examples", () => {
    expect(normalizeIntents([" Hỏi giá ", "hỏi giá", "", "Đổi trả"])).toEqual([
      "Hỏi giá",
      "Đổi trả",
    ])
  })
  test("bounds context by message and character budget without inventing coverage", () => {
    const messages = Array.from({ length: 120 }, (_, index) => ({
      text: "a",
      source: {
        id: String(index),
        hash: "hash",
        createdAt: "2026-12-27T01:00:00Z",
        acceptedAt: "2026-12-27T01:00:00Z",
      },
    }))
    expect(boundedContext(messages)).toEqual(messages.slice(-100))
    expect(
      boundedContext(
        messages.map((item) => ({ ...item, text: "a".repeat(1000) })),
      ),
    ).toHaveLength(48)
  })
  test("orders the transcript by message time, not acceptance time", () => {
    const source = (id: string, createdAt: string, acceptedAt: string) => ({
      id,
      hash: "hash",
      createdAt,
      acceptedAt,
    })
    // The question arrived late (webhook delay) but was sent before the answer.
    const question = {
      text: "Where is my order?",
      source: source("10", "2026-12-27T01:00:00Z", "2026-12-27T01:05:00Z"),
    }
    const answer = {
      text: "It ships today.",
      source: source("9", "2026-12-27T01:02:00Z", "2026-12-27T01:02:00Z"),
    }
    expect(boundedContext([answer, question])).toEqual([question, answer])
  })
  test("maps every eligible sender type to a model role", () => {
    for (const senderType of Object.keys(CI_SENDER_ROLES)) {
      expect(
        eligibleMessage(
          message({ senderType: senderType as MessageModel["senderType"] }),
        ),
      ).toBe(true)
    }
    expect(eligibleMessage(message({ senderType: "system" }))).toBe(false)
  })
})
