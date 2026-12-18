import { describe, expect, test } from "vitest"
import {
  attachmentRefOf,
  BATCH_ACTIONS,
  buildPartInput,
  nextBatchAction,
  type PartTrack,
} from "../attachment-batch"
import {
  type ComposerBatch,
  createLocalAttachment,
  type DraftAttachment,
  type LibraryAttachment,
} from "../composer-draft"
import {
  createSendQueue,
  enqueueSend,
  markSendSubmitted,
  settleSend,
} from "../send-queue"

const library: LibraryAttachment = {
  kind: "library",
  id: "9",
  url: "https://example.com/a.png",
  name: "a.png",
  mimeType: "image/png",
  size: 10,
}
const uploaded = (uploadId: string | null): DraftAttachment => ({
  ...createLocalAttachment(new File(["x"], "b.pdf"), "local-1"),
  uploadId,
})

const batch: ComposerBatch = {
  batchId: "b1",
  text: "hi",
  attachments: [uploaded("77"), library],
  target: {
    channel: "webchat",
    kind: "message",
    isReview: false,
    fields: { replyToMessageId: "m1" },
  },
  parts: null,
  confirmedParts: 0,
}

describe("buildPartInput", () => {
  test("gives the text only to the part that has it and keeps the files in order", () => {
    const input = buildPartInput(
      batch,
      { text: "hi", attachmentIds: ["local-1", "9"] },
      "c1",
    )

    expect(input).toEqual({
      replyToMessageId: "m1",
      clientId: "c1",
      text: "hi",
      attachments: [{ uploadId: "77" }, { mediaFileId: "9" }],
    })
  })

  test("a text part carries no attachments key (an empty list is invalid)", () => {
    expect(
      buildPartInput(batch, { text: "hi", attachmentIds: [] }, "c1"),
    ).toEqual({ replyToMessageId: "m1", clientId: "c1", text: "hi" })
  })

  test("is null while a file of the part has no upload", () => {
    const pending: ComposerBatch = { ...batch, attachments: [uploaded(null)] }

    expect(
      buildPartInput(pending, { attachmentIds: ["local-1"] }, "c1"),
    ).toBeNull()
    expect(attachmentRefOf(uploaded(null))).toBeNull()
  })
})

describe("nextBatchAction", () => {
  const track: PartTrack = { clientId: "c1", started: false, failed: false }
  const queued = enqueueSend(createSendQueue<unknown>(), {
    clientId: "c1",
    input: {},
    batchId: "b1",
  })

  test("waits while the part is queued or in flight", () => {
    expect(nextBatchAction(track, queued)).toBe(BATCH_ACTIONS.wait)
    const inFlight = markSendSubmitted(queued, "c1", 0)
    expect(nextBatchAction({ ...track, started: true }, inFlight)).toBe(
      BATCH_ACTIONS.wait,
    )
  })

  test("confirms a part the channel accepted", () => {
    const accepted = settleSend(
      markSendSubmitted(queued, "c1", 0),
      { clientId: "c1", error: null },
      1,
    )

    expect(nextBatchAction({ ...track, started: true }, accepted)).toBe(
      BATCH_ACTIONS.confirm,
    )
  })

  test("a part that left the queue without being submitted was discarded, not accepted", () => {
    expect(nextBatchAction(track, createSendQueue<unknown>())).toBe(
      BATCH_ACTIONS.dropped,
    )
  })

  test("marks a part the channel failed, then waits for its resend", () => {
    const failed = settleSend(
      markSendSubmitted(queued, "c1", 0),
      { clientId: "c1", messageId: "m9", error: "boom" },
      1,
    )
    const started = { ...track, started: true }

    expect(nextBatchAction(started, failed)).toBe(BATCH_ACTIONS.markFailed)
    expect(nextBatchAction({ ...started, failed: true }, failed)).toBe(
      BATCH_ACTIONS.markFailed,
    )
  })

  test("an unconfirmed part asks the agent instead of going on", () => {
    const lost = {
      ...markSendSubmitted(queued, "c1", 0),
    }
    const expired = {
      ...lost,
      inFlight: null,
      holdReason: "unconfirmed" as const,
      heldBy: { clientId: "c1" },
    }

    expect(nextBatchAction({ ...track, started: true }, expired)).toBe(
      BATCH_ACTIONS.unconfirmed,
    )
  })
})
