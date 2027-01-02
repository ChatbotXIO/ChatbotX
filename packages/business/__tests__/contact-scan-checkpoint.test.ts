import type {
  ContactScanCheckpoint,
  ContactScanCheckpointItem,
} from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import {
  findCheckpointItem,
  markCheckpointItemsDone,
  readContactScanCheckpoint,
} from "../src/contact-scan/checkpoint"

const item = (conversationId: string, done = false) => ({
  conversationId,
  sourceId: `src-${conversationId}`,
  updatedAt: "2026-12-01T00:00:00.000Z",
  done,
})

const checkpoint = (
  items: ContactScanCheckpointItem[],
): ContactScanCheckpoint => ({
  v: 1,
  batch: {
    pageNumber: 1,
    nextCursor: null,
    oldestUpdatedAt: null,
    stopAll: false,
    imported: true,
    items,
  },
  discoveryRequests: 7,
})

describe("readContactScanCheckpoint", () => {
  test("accepts a stored checkpoint, with or without a batch", () => {
    expect(
      readContactScanCheckpoint(checkpoint([item("a")])).batch?.items,
    ).toHaveLength(1)
    expect(
      readContactScanCheckpoint({ v: 1, batch: null, discoveryRequests: 0 }),
    ).toEqual({ v: 1, batch: null, discoveryRequests: 0 })
  })

  test.each([
    ["nothing stored", null],
    ["another version", { v: 2, batch: null, discoveryRequests: 0 }],
    [
      "a malformed batch",
      { v: 1, batch: { items: "x" }, discoveryRequests: 0 },
    ],
  ])("refuses %s instead of guessing", (_name, stored) => {
    expect(() => readContactScanCheckpoint(stored)).toThrow(
      "checkpoint is missing or malformed",
    )
  })
})

describe("findCheckpointItem", () => {
  test("finds the conversation in the batch, or null", () => {
    const stored = checkpoint([item("a"), item("b")])

    expect(findCheckpointItem(stored, "b")?.sourceId).toBe("src-b")
    expect(findCheckpointItem(stored, "z")).toBeNull()
    expect(
      findCheckpointItem({ v: 1, batch: null, discoveryRequests: 0 }, "a"),
    ).toBeNull()
  })
})

describe("markCheckpointItemsDone", () => {
  test("marks the named items and counts only those not done before", () => {
    const stored = checkpoint([item("a"), item("b", true), item("c")])

    const result = markCheckpointItemsDone(stored, ["a", "b"])

    expect(result.newlyDone).toBe(1)
    expect(result.checkpoint.batch?.items.map((i) => i.done)).toEqual([
      true,
      true,
      false,
    ])
  })

  test("a finished item drops its reading state; an open one keeps everything", () => {
    const reading = {
      ...item("a"),
      contact: { sourceId: "src-a", firstName: "Ann" },
      contactId: "c-a",
      contactInboxId: "ci-a",
      messageCursor: "m2",
      pagesRead: 3,
      seenCursors: ["m1", "m2"],
      coverageLimited: true,
      discovery: {
        contentRowsSeen: 4,
        pastWindow: false,
        pagesPastWindow: 0,
        found: { phoneNumber: "+84912345678" },
      },
    }
    const open = { ...reading, conversationId: "b", sourceId: "src-b" }

    const result = markCheckpointItemsDone(checkpoint([reading, open]), ["a"])

    expect(result.checkpoint.batch?.items).toEqual([
      {
        conversationId: "a",
        sourceId: "src-a",
        updatedAt: "2026-12-01T00:00:00.000Z",
        done: true,
      },
      open,
    ])
  })

  test("a replay counts nothing again", () => {
    const once = markCheckpointItemsDone(checkpoint([item("a")]), ["a"])

    expect(markCheckpointItemsDone(once.checkpoint, ["a"]).newlyDone).toBe(0)
  })

  test("a conversation the batch does not hold is not counted", () => {
    expect(
      markCheckpointItemsDone(checkpoint([item("a")]), ["z"]).newlyDone,
    ).toBe(0)
  })

  test("keeps the run-wide budget and does not change its input", () => {
    const stored = checkpoint([item("a")])

    const result = markCheckpointItemsDone(stored, ["a"])

    expect(result.checkpoint.discoveryRequests).toBe(7)
    expect(stored.batch?.items[0]?.done).toBe(false)
  })

  test("without a batch there is nothing to mark", () => {
    const empty: ContactScanCheckpoint = {
      v: 1,
      batch: null,
      discoveryRequests: 3,
    }

    expect(markCheckpointItemsDone(empty, ["a"])).toEqual({
      checkpoint: empty,
      newlyDone: 0,
    })
  })
})
