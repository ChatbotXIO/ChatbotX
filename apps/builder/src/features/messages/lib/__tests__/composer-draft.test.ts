// @vitest-environment node
import { describe, expect, test } from "vitest"
import {
  addLibraryFiles,
  addLocalFiles,
  COMPOSER_PHASES,
  type ComposerBatchPart,
  type ComposerBatchTarget,
  type ComposerDraft,
  type ComposerReplyDestination,
  type ComposerTarget,
  createComposerDraft,
  LOCAL_ATTACHMENT_STATUSES,
  type LocalAttachment,
  mergeReturnedText,
  refusalForSend,
  removeAttachment,
  setDraftText,
  UPLOAD_FAILURES,
} from "../composer-draft"
import {
  BEGIN_SEND_STATUSES,
  beginSend,
  cancelBatch,
  canSend,
  confirmPart,
  discardRecovery,
  dropUnresolvedDestination,
  hasSameContent,
  isBatchUploaded,
  localFilesOf,
  markHandedOff,
  markUploaded,
  markUploadFailed,
  markUploadProgress,
  markUploadStarted,
  mergeRestoredDraft,
  nextUploads,
  releaseBatch,
  resendRecovery,
  retryFailedUploads,
  reuploadExpired,
  setReplyDestination,
  splitDraftIntoParts,
  splitDuplicateFiles,
  uploadProgress,
  wouldLoseDraftOnLeave,
} from "../composer-draft-send"

const MB = 1_000_000
const direct: ComposerTarget = { channel: "api", kind: "message" }
const whatsappTarget: ComposerTarget = { channel: "whatsapp", kind: "message" }
const messenger: ComposerTarget = { channel: "messenger", kind: "message" }

const file = (name: string, size = 10, type = "image/png", fill = 1): File =>
  new File([new Uint8Array(size).fill(fill)], name, { type })

/** A file that claims a size without allocating it. */
const sized = (name: string, size: number, type = "image/png"): File => {
  const value = file(name, 1, type)
  Object.defineProperty(value, "size", { value: size })
  return value
}

const whatsappSend: ComposerBatchTarget = {
  ...whatsappTarget,
  isReview: false,
  fields: {},
}
const sendTarget: ComposerBatchTarget = {
  ...direct,
  isReview: false,
  fields: {},
}

/** Starts a send that is expected to be allowed. */
const begin = (
  draft: ComposerDraft,
  batchId = "b1",
  target: ComposerBatchTarget = sendTarget,
): ComposerDraft => {
  const result = beginSend(draft, batchId, target)
  if (result.status !== BEGIN_SEND_STATUSES.started) {
    throw new Error(`send did not start: ${result.status}`)
  }
  return result.draft
}

const draftWith = (
  files: File[],
  target: ComposerTarget = direct,
  text = "",
): ComposerDraft => {
  const added = addLocalFiles(createComposerDraft(), files, target)
  return setDraftText(added.draft, text)
}

const locals = (draft: ComposerDraft): LocalAttachment[] =>
  (draft.batch?.attachments ?? draft.attachments).filter(
    (item): item is LocalAttachment => item.kind === "local",
  )

const uploadAll = (draft: ComposerDraft): ComposerDraft =>
  locals(draft).reduce(
    (current, item) => markUploaded(current, "b1", item.id, `up-${item.id}`),
    draft,
  )

describe("adding files", () => {
  test("adds files in order and keeps the others when one is refused", () => {
    const result = addLocalFiles(
      createComposerDraft(),
      [file("a.png"), file("empty.png", 0), file("b.png")],
      direct,
    )
    expect(result.draft.attachments.map((item) => item.name)).toEqual([
      "a.png",
      "b.png",
    ])
    expect(result.added).toBe(2)
    expect(result.refused).toEqual([{ reason: "empty", fileName: "empty.png" }])
  })

  test("refuses a file over the channel's size by name and keeps the rest", () => {
    const result = addLocalFiles(
      createComposerDraft(),
      [sized("big.png", 26 * MB), file("ok.png")],
      messenger,
    )
    expect(result.draft.attachments.map((item) => item.name)).toEqual([
      "ok.png",
    ])
    expect(result.refused).toEqual([
      {
        reason: "rule",
        refusal: {
          reason: "fileTooLarge",
          fileName: "big.png",
          maxBytes: 25 * MB,
        },
      },
    ])
  })

  test("accepts exactly the limit and refuses one byte over", () => {
    const atLimit = addLocalFiles(
      createComposerDraft(),
      [sized("a.png", 25 * MB)],
      messenger,
    )
    const over = addLocalFiles(
      createComposerDraft(),
      [sized("b.png", 25 * MB + 1)],
      messenger,
    )
    expect(atLimit.added).toBe(1)
    expect(over.added).toBe(0)
  })

  test("takes what fits under 10 and counts the rest as left out", () => {
    const files = Array.from({ length: 12 }, (_, index) =>
      file(`f${index}.png`),
    )
    const result = addLocalFiles(createComposerDraft(), files, direct)
    expect(result.draft.attachments).toHaveLength(10)
    expect(result.leftOut).toBe(2)
    expect(result.refused).toEqual([])
  })

  test("counts files already in the tray against the 10", () => {
    const first = draftWith(
      Array.from({ length: 9 }, (_, index) => file(`f${index}.png`)),
    )
    const result = addLocalFiles(first, [file("x.png"), file("y.png")], direct)
    expect(result.draft.attachments).toHaveLength(10)
    expect(result.leftOut).toBe(1)
  })

  test("refuses a format the channel does not take (WebP on WhatsApp)", () => {
    const result = addLocalFiles(
      createComposerDraft(),
      [file("a.webp", 10, "image/webp")],
      { channel: "whatsapp", kind: "message" },
    )
    expect(result.added).toBe(0)
    expect(result.refused[0]).toMatchObject({
      reason: "rule",
      refusal: { reason: "formatNotSupported" },
    })
  })

  test("refuses everything where the channel takes no attachments", () => {
    const result = addLocalFiles(createComposerDraft(), [file("a.png")], {
      channel: "threads",
      kind: "message",
    })
    expect(result.refused[0]).toMatchObject({
      refusal: { reason: "attachmentsNotSupported" },
    })
  })

  test("a private reply refuses a mix that needs two messages", () => {
    const target: ComposerTarget = {
      channel: "messenger",
      kind: "privateReply",
    }
    const result = addLocalFiles(
      createComposerDraft(),
      [file("a.png"), file("b.pdf", 10, "application/pdf")],
      target,
    )
    expect(result.draft.attachments).toHaveLength(1)
    expect(result.refused[0]).toMatchObject({
      refusal: { reason: "singleMessageOnly" },
    })
  })

  test("a refusal never names a file already in the tray", () => {
    // A PDF was added to a message; the agent then switched to a public
    // comment reply, which takes one image and nothing else.
    const withPdf = draftWith([file("price.pdf", 10, "application/pdf")])
    const comment: ComposerTarget = { channel: "messenger", kind: "comment" }
    const result = addLocalFiles(withPdf, [file("photo.png")], comment)
    expect(result.refused).toEqual([])
    expect(result.added).toBe(1)
    expect(result.draft.attachments.map((item) => item.name)).toEqual([
      "price.pdf",
      "photo.png",
    ])
    // The PDF is named only when sending.
    expect(
      refusalForSend(comment, {
        text: "",
        attachments: result.draft.attachments,
      }),
    ).toMatchObject({ fileName: "price.pdf" })
    // A second image over the comment limit is left out, not blamed on the PDF.
    const second = addLocalFiles(result.draft, [file("two.png")], comment)
    expect(second.refused).toEqual([])
    expect(second.leftOut).toBe(1)
  })

  test("a tray of ten files the new target refuses still counts", () => {
    const ten = draftWith(
      Array.from({ length: 10 }, (_, i) =>
        file(`d${i}.pdf`, 10, "application/pdf"),
      ),
    )
    const comment: ComposerTarget = { channel: "messenger", kind: "comment" }
    const result = addLocalFiles(ten, [file("photo.png")], comment)
    expect(result.added).toBe(0)
    expect(result.leftOut).toBe(1)
    expect(result.draft.attachments).toHaveLength(10)
  })

  test("adds nothing while a batch is being sent", () => {
    const sending = begin(draftWith([file("a.png")]), "b1")
    expect(sending).not.toBeNull()
    const result = addLocalFiles(sending, [file("b.png")], direct)
    expect(result.added).toBe(0)
    expect(result.draft).toBe(sending)
  })

  test("a File Manager file already in the tray is not added twice", () => {
    const item = {
      id: "7",
      url: "https://x/a.png",
      name: "a.png",
      mimeType: "image/png",
      size: 5,
    }
    const once = addLibraryFiles(createComposerDraft(), [item], direct)
    const twice = addLibraryFiles(once.draft, [item], direct)
    expect(twice.draft.attachments).toHaveLength(1)
    expect(twice.added).toBe(0)
  })

  test("local and library files share the same limit", () => {
    const library = Array.from({ length: 10 }, (_, index) => ({
      id: String(index),
      url: "u",
      name: `l${index}.png`,
      mimeType: "image/png",
      size: 5,
    }))
    const full = addLibraryFiles(createComposerDraft(), library, direct).draft
    const result = addLocalFiles(full, [file("x.png")], direct)
    expect(result.leftOut).toBe(1)
  })

  test("remove drops one file, and only while editing", () => {
    const draft = draftWith([file("a.png"), file("b.png")])
    const [first] = draft.attachments
    const removed = removeAttachment(draft, first?.id ?? "")
    expect(removed.attachments.map((item) => item.name)).toEqual(["b.png"])
    const sending = begin(draft, "b1")
    expect(removeAttachment(sending, first?.id ?? "")).toBe(sending)
  })
})

describe("duplicates", () => {
  test("same bytes with different names are one file", async () => {
    const result = await splitDuplicateFiles(
      [file("a.png", 20, "image/png", 5)],
      [file("copy.png", 20, "image/png", 5)],
    )
    expect(result.duplicates.map((item) => item.name)).toEqual(["copy.png"])
    expect(result.unique).toEqual([])
  })

  test("different files with the same name stay two", async () => {
    const result = await splitDuplicateFiles(
      [file("image.png", 20, "image/png", 5)],
      [file("image.png", 20, "image/png", 6)],
    )
    expect(result.unique).toHaveLength(1)
  })

  test("copies inside one paste count once", async () => {
    const result = await splitDuplicateFiles(
      [],
      [file("a.png", 8, "image/png", 3), file("b.png", 8, "image/png", 3)],
    )
    expect(result.unique.map((item) => item.name)).toEqual(["a.png"])
    expect(result.duplicates).toHaveLength(1)
  })

  test("a file of another size is never read", async () => {
    let reads = 0
    const other = file("b.png", 30)
    const spy = file("a.png", 20)
    spy.slice = () => {
      reads += 1
      return new Blob()
    }
    expect(await hasSameContent(spy, other)).toBe(false)
    expect(reads).toBe(0)
  })

  test("stops at the first chunk that differs", async () => {
    const bytesA = new Uint8Array(100).fill(1)
    const bytesB = new Uint8Array(100).fill(1)
    bytesB[0] = 2
    let slices = 0
    const first = new Blob([bytesA])
    const originalSlice = first.slice.bind(first)
    first.slice = (start, end) => {
      slices += 1
      return originalSlice(start, end)
    }
    expect(await hasSameContent(first, new Blob([bytesB]), 10)).toBe(false)
    expect(slices).toBe(1)
  })

  test("finds a difference in the last chunk", async () => {
    const bytesA = new Uint8Array(95).fill(1)
    const bytesB = new Uint8Array(95).fill(1)
    bytesB[94] = 9
    expect(
      await hasSameContent(new Blob([bytesA]), new Blob([bytesB]), 10),
    ).toBe(false)
    expect(
      await hasSameContent(new Blob([bytesA]), new Blob([bytesA]), 10),
    ).toBe(true)
  })

  test("localFilesOf lists only this browser's files", () => {
    const draft = addLibraryFiles(
      draftWith([file("a.png")]),
      [{ id: "1", url: "u", name: "l.png", mimeType: "image/png", size: 4 }],
      direct,
    ).draft
    expect(localFilesOf(draft).map((item) => item.name)).toEqual(["a.png"])
  })
})

describe("text merge", () => {
  test("returned text goes in front of the new text, on its own line", () => {
    expect(mergeReturnedText("first", "second")).toBe("first\nsecond")
  })

  test("nothing typed meanwhile: the returned text alone", () => {
    expect(mergeReturnedText("first", "  ")).toBe("first")
  })

  test("nothing returned: what was typed", () => {
    expect(mergeReturnedText("", "second")).toBe("second")
  })
})

describe("send lifecycle", () => {
  test("Send moves text and files into a batch and empties the composer", () => {
    const draft = draftWith([file("a.png")], direct, "hello")
    const started = begin(draft, "b1")
    expect(started.text).toBe("")
    expect(started.attachments).toEqual([])
    expect(started.phase).toBe(COMPOSER_PHASES.uploading)
    expect(started.batch?.text).toBe("hello")
    expect(started.batch?.attachments).toHaveLength(1)
    expect(started.batch?.target).toEqual(sendTarget)
  })

  test("a text-only send does not use the batch", () => {
    expect(
      beginSend(setDraftText(createComposerDraft(), "hi"), "b1", sendTarget),
    ).toEqual({ status: BEGIN_SEND_STATUSES.notApplicable })
  })

  test("Send waits while a batch is sent, and the agent can still type", () => {
    const started = begin(draftWith([file("a.png")]), "b1")
    expect(canSend(started)).toBe(false)
    const typing = setDraftText(started, "next")
    expect(typing.text).toBe("next")
    expect(canSend(typing)).toBe(false)
    expect(beginSend(typing, "b2", sendTarget).status).toBe(
      BEGIN_SEND_STATUSES.notApplicable,
    )
  })

  test("uploads start three at a time, in order", () => {
    const started = begin(
      draftWith(Array.from({ length: 5 }, (_, i) => file(`f${i}.png`))),
      "b1",
    )
    const firstWave = nextUploads(started)
    expect(firstWave.map((item) => item.name)).toEqual([
      "f0.png",
      "f1.png",
      "f2.png",
    ])
    const running = firstWave.reduce(
      (draft, item) => markUploadStarted(draft, "b1", item.id),
      started,
    )
    expect(nextUploads(running)).toEqual([])
    const [done] = firstWave
    const freed = markUploaded(running, "b1", done?.id ?? "", "u1")
    expect(nextUploads(freed).map((item) => item.name)).toEqual(["f3.png"])
  })

  test("progress is clamped and tracked per file", () => {
    const started = begin(draftWith([file("a.png")]), "b1")
    const id = locals(started)[0]?.id ?? ""
    const running = markUploadProgress(
      markUploadStarted(started, "b1", id),
      "b1",
      id,
      140,
    )
    expect(locals(running)[0]?.percent).toBe(100)
  })

  test("retry uploads only what failed", () => {
    let draft = begin(
      draftWith([file("a.png"), file("b.png"), file("c.png")]),
      "b1",
    )
    const [a, b, c] = locals(draft)
    draft = markUploaded(draft, "b1", a?.id ?? "", "ua")
    draft = markUploadFailed(draft, "b1", b?.id ?? "", UPLOAD_FAILURES.transfer)
    draft = markUploadStarted(draft, "b1", c?.id ?? "")
    expect(nextUploads(draft)).toEqual([])
    draft = retryFailedUploads(draft, "b1")
    expect(nextUploads(draft).map((item) => item.name)).toEqual(["b.png"])
    expect(locals(draft)[0]?.status).toBe(LOCAL_ATTACHMENT_STATUSES.uploaded)
    expect(locals(draft)[2]?.status).toBe(LOCAL_ATTACHMENT_STATUSES.uploading)
  })

  test("not ready for handoff until every file is uploaded", () => {
    const started = begin(draftWith([file("a.png"), file("b.png")]), "b1")
    expect(isBatchUploaded(started)).toBe(false)
    expect(markHandedOff(started, "b1")).toBe(started)
    expect(uploadProgress(started)).toEqual({ done: 0, total: 2 })
    expect(isBatchUploaded(uploadAll(started))).toBe(true)
    expect(uploadProgress(uploadAll(started))).toEqual({ done: 2, total: 2 })
  })

  test("library files need no upload", () => {
    const draft = addLibraryFiles(
      createComposerDraft(),
      [{ id: "1", url: "u", name: "l.png", mimeType: "image/png", size: 4 }],
      direct,
    ).draft
    const started = begin(draft, "b1")
    expect(isBatchUploaded(started)).toBe(true)
    expect(nextUploads(started)).toEqual([])
  })

  test("cancel returns text and files, uploaded ones keep their upload id", () => {
    let draft = begin(
      draftWith([file("a.png"), file("b.png")], direct, "hello"),
      "b1",
    )
    const [a, b] = locals(draft)
    draft = markUploaded(draft, "b1", a?.id ?? "", "ua")
    draft = markUploadStarted(draft, "b1", b?.id ?? "")
    draft = setDraftText(draft, "typed meanwhile")
    const cancelled = cancelBatch(draft)
    expect(cancelled.phase).toBe(COMPOSER_PHASES.editing)
    expect(cancelled.batch).toBeNull()
    expect(cancelled.text).toBe("hello\ntyped meanwhile")
    expect(locals(cancelled).map((item) => item.status)).toEqual([
      LOCAL_ATTACHMENT_STATUSES.uploaded,
      LOCAL_ATTACHMENT_STATUSES.ready,
    ])
    expect(locals(cancelled)[0]?.uploadId).toBe("ua")
    expect(locals(cancelled)[1]?.percent).toBe(0)
  })

  test("cancel does nothing once the parts are handed off", () => {
    const sending = handedOff(draftWith([file("a.png")]))
    expect(cancelBatch(sending)).toBe(sending)
  })

  test("the last confirmed part ends the batch", () => {
    const sending = handedOff(
      draftWith([file("a.png")], whatsappTarget, "hi"),
      whatsappSend,
    )
    expect(sending.phase).toBe(COMPOSER_PHASES.sending)
    expect(sending.batch?.parts).toHaveLength(2)
    const afterFirst = confirmPart(sending, "b1", 0)
    expect(afterFirst.batch?.confirmedParts).toBe(1)
    expect(afterFirst.phase).toBe(COMPOSER_PHASES.sending)
    const afterLast = confirmPart(afterFirst, "b1", 1)
    expect(afterLast.phase).toBe(COMPOSER_PHASES.editing)
    expect(afterLast.batch).toBeNull()
  })

  test("a repeated, early or foreign confirmation changes nothing", () => {
    const sending = handedOff(
      draftWith([file("a.png")], whatsappTarget, "hi"),
      whatsappSend,
    )
    const afterFirst = confirmPart(sending, "b1", 0)
    expect(confirmPart(afterFirst, "b1", 0)).toBe(afterFirst)
    expect(confirmPart(afterFirst, "b1", 2)).toBe(afterFirst)
    expect(confirmPart(afterFirst, "other", 1)).toBe(afterFirst)
    expect(afterFirst.batch?.confirmedParts).toBe(1)
  })

  test("a refusal returns the refused part and those behind it only", () => {
    const sending = handedOff(
      draftWith(
        [file("a.png"), file("b.pdf", 10, "application/pdf")],
        whatsappTarget,
        "hello",
      ),
      whatsappSend,
    )
    const [a, b] = locals(sending)
    expect(sending.batch?.parts).toHaveLength(3)
    const afterText = confirmPart(sending, "b1", 0)
    const released = releaseBatch(afterText, "b1", 1, {
      mayHaveBeenSent: false,
    })
    expect(released.text).toBe("")
    expect(released.attachments.map((item) => item.id)).toEqual([a?.id, b?.id])
    const afterFirstFile = confirmPart(afterText, "b1", 1)
    const releasedLater = releaseBatch(afterFirstFile, "b1", 2, {
      mayHaveBeenSent: false,
    })
    expect(releasedLater.attachments.map((item) => item.id)).toEqual([b?.id])
    expect(releasedLater.text).toBe("")
  })

  test("a refusal at the first part gives the text back too", () => {
    const sending = handedOff(draftWith([file("a.png")], direct, "hello"))
    const released = releaseBatch(sending, "b1", 0, { mayHaveBeenSent: false })
    expect(released.text).toBe("hello")
    expect(released.attachments).toHaveLength(1)
  })

  test("a refusal of another batch releases nothing", () => {
    const sending = handedOff(draftWith([file("a.png")], direct, "hello"))
    expect(releaseBatch(sending, "old", 0, { mayHaveBeenSent: false })).toBe(
      sending,
    )
  })

  test("a submit error that may have created the message asks the agent", () => {
    const sending = handedOff(draftWith([file("a.png")], direct, "hi"))
    const released = releaseBatch(sending, "b1", 0, { mayHaveBeenSent: true })
    expect(released.text).toBe("")
    expect(released.attachments).toEqual([])
    expect(released.recovery?.text).toBe("hi")
    expect(canSend(setDraftText(released, "more"))).toBe(false)
  })

  test("the text of a message that may have been sent stays in the recovery with its files", () => {
    const sending = handedOff(
      draftWith([file("a.png")], whatsappTarget, "hi"),
      whatsappSend,
    )
    expect(sending.batch?.parts).toHaveLength(2)
    const released = releaseBatch(sending, "b1", 0, { mayHaveBeenSent: true })
    expect(released.text).toBe("")
    expect(released.recovery?.text).toBe("hi")
    expect(released.recovery?.attachments).toHaveLength(1)
  })

  test("Discard drops the message, Send again reuses the upload ids", () => {
    const sending = handedOff(draftWith([file("a.png")], direct, "hi"))
    const released = releaseBatch(sending, "b1", 0, { mayHaveBeenSent: true })
    expect(discardRecovery(released).recovery).toBeNull()
    expect(canSend(setDraftText(discardRecovery(released), "x"))).toBe(true)
    const result = resendRecovery(released, "b2")
    expect(result.status).toBe(BEGIN_SEND_STATUSES.started)
    const again = result.status === "started" ? result.draft : released
    expect(again.recovery).toBeNull()
    expect(again.phase).toBe(COMPOSER_PHASES.uploading)
    expect(again.batch?.batchId).toBe("b2")
    expect(locals(again)[0]?.uploadId).toBe(locals(sending)[0]?.uploadId)
    expect(isBatchUploaded(again)).toBe(true)
  })

  test("Send again keeps the target of the first send", () => {
    const privateReply: ComposerBatchTarget = {
      channel: "messenger",
      kind: "privateReply",
      isReview: false,
      fields: { isPrivateReply: true, replyToMessageId: "m7" },
    }
    const sending = handedOff(draftWith([file("a.png")], direct), privateReply)
    const released = releaseBatch(sending, "b1", 0, { mayHaveBeenSent: true })
    expect(released.recovery?.target).toEqual(privateReply)
    const result = resendRecovery(released, "b2")
    expect(result.status).toBe(BEGIN_SEND_STATUSES.started)
    expect(result.status === "started" && result.draft.batch?.target).toEqual(
      privateReply,
    )
  })

  test("Send again is still checked against the stored target", () => {
    const sending = handedOff(draftWith([file("a.png")], direct, "hi"))
    const released = releaseBatch(sending, "b1", 0, { mayHaveBeenSent: true })
    const threads: ComposerBatchTarget = {
      channel: "threads",
      kind: "message",
      isReview: false,
      fields: {},
    }
    const forced: ComposerDraft = {
      ...released,
      recovery: released.recovery && { ...released.recovery, target: threads },
    }
    expect(resendRecovery(forced, "b2")).toMatchObject({
      status: BEGIN_SEND_STATUSES.refused,
    })
  })

  test("an expired upload is uploaded again from the draft", () => {
    const sending = handedOff(
      draftWith([file("a.png"), file("b.png")], direct, "hi"),
    )
    const [a, b] = locals(sending)
    const again = reuploadExpired(sending, "b1", [a?.uploadId ?? ""])
    expect(again.phase).toBe(COMPOSER_PHASES.uploading)
    expect(locals(again)[0]).toMatchObject({
      status: LOCAL_ATTACHMENT_STATUSES.ready,
      uploadId: null,
    })
    expect(locals(again)[1]?.uploadId).toBe(b?.uploadId)
    expect(nextUploads(again).map((item) => item.name)).toEqual(["a.png"])
    const uploaded = markUploaded(again, "b1", a?.id ?? "", "fresh")
    const resumed = markHandedOff(uploaded, "b1")
    expect(resumed.phase).toBe(COMPOSER_PHASES.sending)
    expect(resumed.batch?.parts).toEqual(sending.batch?.parts)
  })

  test("a late upload answer after cancel and a new send is ignored", () => {
    const first = begin(draftWith([file("a.png")]), "b1")
    const fileId = locals(first)[0]?.id ?? ""
    const cancelled = cancelBatch(first)
    const second = begin(cancelled, "b2")
    // The first batch's upload answers now.
    expect(markUploaded(second, "b1", fileId, "late")).toBe(second)
    expect(markUploadStarted(second, "b1", fileId)).toBe(second)
    expect(markUploadProgress(second, "b1", fileId, 50)).toBe(second)
    expect(
      markUploadFailed(second, "b1", fileId, UPLOAD_FAILURES.transfer),
    ).toBe(second)
    expect(retryFailedUploads(second, "b1")).toBe(second)
    expect(locals(second)[0]?.uploadId).toBeNull()
    expect(
      markHandedOff(markUploaded(second, "b2", fileId, "ok"), "b1"),
    ).toEqual(markUploaded(second, "b2", fileId, "ok"))
  })

  test("the batch keeps the target captured at Send", () => {
    const captured: ComposerBatchTarget = {
      channel: "whatsapp",
      kind: "message",
      isReview: false,
      fields: { replyToMessageId: "m1", isPrivateReply: false },
    }
    const base = draftWith([file("a.png"), file("b.png")], whatsappTarget, "hi")
    const started = begin(base, "b1", captured)
    const sending = markHandedOff(uploadAll(started), "b1")
    expect(sending.batch?.target).toEqual(captured)
    // Split for the captured channel (WhatsApp: text, then each file).
    expect(sending.batch?.parts).toHaveLength(3)
  })

  test("a send the channel cannot take does not start", () => {
    const draft = draftWith([file("a.png")], direct, "hi")
    const threads: ComposerBatchTarget = {
      channel: "threads",
      kind: "message",
      isReview: false,
      fields: {},
    }
    expect(beginSend(draft, "b1", threads)).toMatchObject({
      status: BEGIN_SEND_STATUSES.refused,
      refusal: { reason: "attachmentsNotSupported" },
    })
  })

  test("a private reply that needs two messages is refused at Send", () => {
    const draft = draftWith([file("a.png")], direct, "text and image")
    const privateReply: ComposerBatchTarget = {
      channel: "messenger",
      kind: "privateReply",
      isReview: false,
      fields: { isPrivateReply: true },
    }
    expect(beginSend(draft, "b1", privateReply)).toMatchObject({
      status: BEGIN_SEND_STATUSES.refused,
      refusal: { reason: "singleMessageOnly" },
    })
  })

  test("forgotten uploads are uploaded again when a refusal gives files back", () => {
    const sending = handedOff(draftWith([file("a.png")]))
    const id = locals(sending)[0]?.uploadId ?? ""
    const released = releaseBatch(sending, "b1", 0, {
      mayHaveBeenSent: false,
      forgetUploadIds: [id],
    })
    expect(locals(released)[0]).toMatchObject({
      status: LOCAL_ATTACHMENT_STATUSES.ready,
      uploadId: null,
    })
  })

  test("switching conversation: each draft is its own", () => {
    const one = begin(draftWith([file("a.png")]), "b1")
    const other = createComposerDraft()
    expect(other.batch).toBeNull()
    expect(one.batch?.batchId).toBe("b1")
  })
})

describe("splitting a draft into parts", () => {
  const content = (attachments: ComposerDraft["attachments"], text = "") => ({
    text,
    attachments,
  })
  const target = (
    channel: ComposerTarget["channel"],
    kind: ComposerTarget["kind"] = "message",
    isReview = false,
  ) => ({ channel, kind, isReview })

  const mixed = (
    channel: ComposerTarget["channel"],
  ): ComposerDraft["attachments"] =>
    addLocalFiles(
      createComposerDraft(),
      [file("1.png"), file("doc.pdf", 10, "application/pdf"), file("2.png")],
      { channel, kind: "message" },
    ).draft.attachments

  const names = (
    attachments: ComposerDraft["attachments"],
    parts: ComposerBatchPart[],
  ): string[][] =>
    parts.map((part) =>
      part.attachmentIds.map(
        (id) => attachments.find((item) => item.id === id)?.name ?? "?",
      ),
    )

  test("Messenger: text, images together, then each other file", () => {
    const attachments = mixed("messenger")
    const parts = splitDraftIntoParts(
      target("messenger"),
      content(attachments, "hi"),
    )
    expect(parts.map((part) => part.text)).toEqual(["hi", undefined, undefined])
    expect(names(attachments, parts)).toEqual([
      [],
      ["1.png", "2.png"],
      ["doc.pdf"],
    ])
  })

  test("WhatsApp: text, then each file in its order", () => {
    const attachments = mixed("whatsapp")
    const parts = splitDraftIntoParts(
      target("whatsapp"),
      content(attachments, "hi"),
    )
    expect(names(attachments, parts)).toEqual([
      [],
      ["1.png"],
      ["doc.pdf"],
      ["2.png"],
    ])
  })

  test("Telegram: one image and a text become one captioned photo", () => {
    const attachments = addLocalFiles(
      createComposerDraft(),
      [file("1.png"), file("doc.pdf", 10, "application/pdf")],
      { channel: "telegram", kind: "message" },
    ).draft.attachments
    const parts = splitDraftIntoParts(
      target("telegram"),
      content(attachments, "caption"),
    )
    expect(parts[0]?.text).toBe("caption")
    expect(names(attachments, parts)).toEqual([["1.png"], ["doc.pdf"]])
  })

  test("Zalo personal: neighbouring images share a message", () => {
    const attachments = mixed("zaloPersonal")
    const parts = splitDraftIntoParts(
      target("zaloPersonal"),
      content(attachments),
    )
    expect(names(attachments, parts)).toEqual([
      ["1.png"],
      ["doc.pdf"],
      ["2.png"],
    ])
  })

  test("LINE and SMTP are not split", () => {
    for (const channel of ["line", "smtp"] as const) {
      const attachments = mixed(channel)
      const parts = splitDraftIntoParts(
        target(channel),
        content(attachments, "hi"),
      )
      expect(parts).toHaveLength(1)
      expect(parts[0]?.text).toBe("hi")
      expect(parts[0]?.attachmentIds).toHaveLength(3)
    }
  })

  test("the text is only in the first part", () => {
    const attachments = mixed("whatsapp")
    const parts = splitDraftIntoParts(
      target("whatsapp"),
      content(attachments, "hi"),
    )
    expect(parts.filter((part) => part.text !== undefined)).toHaveLength(1)
    expect(parts[0]?.text).toBe("hi")
  })

  test("no text: the first part is the first file", () => {
    const attachments = mixed("whatsapp")
    const parts = splitDraftIntoParts(target("whatsapp"), content(attachments))
    expect(parts[0]?.text).toBeUndefined()
    expect(parts[0]?.attachmentIds).toHaveLength(1)
  })

  test("private, comment and review replies are never split", () => {
    const attachments = mixed("messenger")
    for (const replyTarget of [
      target("messenger", "privateReply"),
      target("messenger", "comment"),
      target("messenger", "message", true),
    ]) {
      const parts = splitDraftIntoParts(replyTarget, content(attachments, "hi"))
      expect(parts).toHaveLength(1)
      expect(parts[0]?.attachmentIds).toHaveLength(3)
    }
  })
})

/** A batch uploaded and handed off, the way the runner leaves it. */
function handedOff(
  draft: ComposerDraft,
  target: ComposerBatchTarget = sendTarget,
): ComposerDraft {
  return markHandedOff(uploadAll(begin(draft, "b1", target)), "b1")
}

describe("the destination of content given back to the composer", () => {
  const privateReplyTarget: ComposerBatchTarget = {
    channel: "messenger",
    kind: "message",
    isReview: false,
    fields: {
      replyToMessageId: "comment-1",
      replyToMessageCreatedAt: new Date("2026-01-01T00:00:00Z"),
      isPrivateReply: true,
    },
  }
  const privateDestination: ComposerReplyDestination = {
    replyToMessageId: "comment-1",
    replyToMessageCreatedAt: new Date("2026-01-01T00:00:00Z"),
    isPrivateReply: true,
  }
  const privateDraft = (): ComposerDraft =>
    draftWith([file("a.png")], messenger, "hello")

  test("a cancel gives the private reply destination back with the content", () => {
    const uploading = begin(privateDraft(), "b1", privateReplyTarget)
    const cancelled = cancelBatch(uploading)
    expect(cancelled.text).toBe("hello")
    expect(cancelled.replyDestination).toEqual(privateReplyTarget.fields)
  })

  test("starting a send hands the destination to the batch", () => {
    const draft = setReplyDestination(privateDraft(), privateDestination)
    const started = begin(draft, "b1", privateReplyTarget)
    expect(started.replyDestination).toBeNull()
    expect(started.batch?.target).toEqual(privateReplyTarget)
  })

  test("a refusal the server proves gives the destination back too", () => {
    const sending = handedOff(privateDraft(), privateReplyTarget)
    const released = releaseBatch(sending, "b1", 0, { mayHaveBeenSent: false })
    expect(released.replyDestination).toEqual(privateReplyTarget.fields)
  })

  test("a message sent without a reply keeps the chip the agent picked meanwhile", () => {
    const picked = setReplyDestination(
      begin(privateDraft(), "b1", sendTarget),
      privateDestination,
    )
    const released = cancelBatch(picked)
    expect(released.replyDestination).toEqual(privateReplyTarget.fields)
  })

  test("a message that may have been sent keeps the target in the recovery only", () => {
    const sending = handedOff(privateDraft(), privateReplyTarget)
    const released = releaseBatch(sending, "b1", 0, { mayHaveBeenSent: true })
    expect(released.recovery?.target).toEqual(privateReplyTarget)
    expect(released.replyDestination).toBeNull()
  })

  test("the agent picking and clearing the chip follows in the draft", () => {
    const destination = privateDestination
    const picked = setReplyDestination(privateDraft(), destination)
    expect(picked.replyDestination).toEqual(destination)
    expect(setReplyDestination(picked, destination)).toBe(picked)
    expect(
      setReplyDestination(picked, { ...destination, isPrivateReply: false })
        .replyDestination?.isPrivateReply,
    ).toBe(false)
    expect(setReplyDestination(picked, null).replyDestination).toBeNull()
  })

  test("when the destination cannot be restored the unsent content goes with it", () => {
    const cancelled = cancelBatch(
      begin(privateDraft(), "b1", privateReplyTarget),
    )
    const dropped = dropUnresolvedDestination(cancelled)
    expect(dropped.replyDestination).toBeNull()
    expect(dropped.text).toBe("")
    expect(dropped.attachments).toEqual([])
    expect(dropped.recovery).toBeNull()
  })

  test("a destination without content is dropped too", () => {
    const empty = setReplyDestination(createComposerDraft(), privateDestination)
    expect(dropUnresolvedDestination(empty).replyDestination).toBeNull()
  })

  test("nothing to drop when there is no destination", () => {
    const draft = setDraftText(createComposerDraft(), "plain")
    expect(dropUnresolvedDestination(draft)).toBe(draft)
  })

  const otherDestination: ComposerReplyDestination = {
    replyToMessageId: "comment-2",
    replyToMessageCreatedAt: new Date("2026-01-02T00:00:00Z"),
    isPrivateReply: true,
  }
  const typedMeanwhile = (draft: ComposerDraft): ComposerDraft =>
    setReplyDestination(setDraftText(draft, "typed"), privateDestination)

  test("a drop waits while a batch is running and the typed content survives its end", () => {
    const sending = typedMeanwhile(handedOff(privateDraft()))
    expect(dropUnresolvedDestination(sending)).toBe(sending)
    const ended = releaseBatch(sending, "b1", 0, { mayHaveBeenSent: true })
    expect(ended.text).toBe("typed")
    expect(ended.replyDestination).toEqual(privateDestination)
    expect(ended.recovery?.text).toBe("hello")
    expect(ended.recovery?.target).toEqual(sendTarget)
  })

  test("a drop waits while a recovery exists, so Send never falls back to public", () => {
    const withRecovery = typedMeanwhile(
      releaseBatch(handedOff(privateDraft()), "b1", 0, {
        mayHaveBeenSent: true,
      }),
    )
    expect(dropUnresolvedDestination(withRecovery)).toBe(withRecovery)
    const freed = dropUnresolvedDestination(discardRecovery(withRecovery))
    expect(freed.text).toBe("")
    expect(freed.replyDestination).toBeNull()
    expect(freed.recovery).toBeNull()
  })

  describe("whether leaving the conversation would lose the draft", () => {
    const PAGE = 3
    const thread = (...ids: string[]) => ids.map((id) => ({ id }))
    const replyTo = (id: string): ComposerReplyDestination => ({
      replyToMessageId: id,
      isPrivateReply: false,
    })
    const typedFor = (id: string): ComposerDraft =>
      setReplyDestination(
        setDraftText(createComposerDraft(), "typed"),
        replyTo(id),
      )

    test("is lost when the replied message is older than the first page", () => {
      expect(
        wouldLoseDraftOnLeave(
          typedFor("old"),
          thread("old", "a", "b", "c"),
          PAGE,
        ),
      ).toBe(true)
    })

    test("is kept when the replied message is within the newest page", () => {
      expect(
        wouldLoseDraftOnLeave(
          typedFor("b"),
          thread("old", "a", "b", "c"),
          PAGE,
        ),
      ).toBe(false)
    })

    test("is lost when the replied message is not loaded at all", () => {
      expect(
        wouldLoseDraftOnLeave(typedFor("gone"), thread("a", "b"), PAGE),
      ).toBe(true)
    })

    test("is kept without a destination", () => {
      expect(
        wouldLoseDraftOnLeave(
          setDraftText(createComposerDraft(), "typed"),
          thread("old", "a", "b", "c"),
          PAGE,
        ),
      ).toBe(false)
    })

    test("is kept when the draft has no content", () => {
      expect(
        wouldLoseDraftOnLeave(
          setReplyDestination(createComposerDraft(), replyTo("old")),
          thread("old", "a", "b", "c"),
          PAGE,
        ),
      ).toBe(false)
    })

    test("is lost with files only", () => {
      const withFile = setReplyDestination(
        addLocalFiles(createComposerDraft(), [file("a.png")], direct).draft,
        replyTo("old"),
      )
      expect(
        wouldLoseDraftOnLeave(withFile, thread("old", "a", "b", "c"), PAGE),
      ).toBe(true)
    })

    test("is kept while a batch is running, because the drop waits", () => {
      const sending = handedOff(privateDraft())
      expect(
        wouldLoseDraftOnLeave(sending, thread("a", "b", "c", "d"), PAGE),
      ).toBe(false)
    })

    test("is kept when there is no draft", () => {
      expect(wouldLoseDraftOnLeave(undefined, thread("a"), PAGE)).toBe(false)
    })
  })

  describe("merging the draft read back from the browser", () => {
    const saved = setReplyDestination(
      setDraftText(createComposerDraft(), "saved"),
      privateDestination,
    )
    const publicDestination: ComposerReplyDestination = {
      replyToMessageId: "comment-1",
      isPrivateReply: false,
    }
    const merge = (current: ComposerDraft) =>
      mergeRestoredDraft(current, saved, "messenger", false)

    test("goes in front of an empty draft with its destination", () => {
      const merged = merge(createComposerDraft())
      expect(merged.text).toBe("saved")
      expect(merged.replyDestination).toEqual(privateDestination)
      expect(merged.recovery).toBeNull()
    })

    test("goes in front of typed text under the same destination", () => {
      const merged = merge(
        setReplyDestination(
          setDraftText(createComposerDraft(), "typed"),
          privateDestination,
        ),
      )
      expect(merged.text).toBe(mergeReturnedText("saved", "typed"))
      expect(merged.replyDestination).toEqual(privateDestination)
      expect(merged.recovery).toBeNull()
    })

    test("waits as a recovery with its own target when typed text has another destination", () => {
      const typed = setReplyDestination(
        setDraftText(createComposerDraft(), "typed"),
        publicDestination,
      )
      const merged = merge(typed)
      expect(merged.text).toBe("typed")
      expect(merged.replyDestination).toEqual(publicDestination)
      expect(merged.recovery).toMatchObject({
        text: "saved",
        target: {
          channel: "messenger",
          kind: "privateReply",
          fields: privateDestination,
        },
      })
    })

    test("is added to an existing recovery, never replacing it", () => {
      const typed = {
        ...setReplyDestination(
          setDraftText(createComposerDraft(), "typed"),
          publicDestination,
        ),
        recovery: { text: "old", attachments: [], target: privateReplyTarget },
      }
      const merged = merge(typed)
      expect(merged.recovery?.text).toBe(mergeReturnedText("old", "saved"))
      expect(merged.recovery?.target).toEqual(privateReplyTarget)
    })

    test("is never joined to a waiting recovery that has another destination", () => {
      const publicRecovery = {
        text: "Public reply",
        attachments: [],
        target: {
          ...privateReplyTarget,
          fields: publicDestination,
        },
      }
      const typed = {
        ...setReplyDestination(
          setDraftText(createComposerDraft(), "typed"),
          publicDestination,
        ),
        recovery: publicRecovery,
      }
      const merged = merge(typed)
      expect(merged.recovery).toEqual(publicRecovery)
      expect(merged.text).toBe("typed")
    })
  })

  test("returned content never lands under a destination the agent changed", () => {
    const uploading = begin(privateDraft(), "b1", privateReplyTarget)
    const typed = setReplyDestination(
      setDraftText(uploading, "typed"),
      otherDestination,
    )
    const cancelled = cancelBatch(typed)
    expect(cancelled.text).toBe("typed")
    expect(cancelled.replyDestination).toEqual(otherDestination)
    expect(cancelled.recovery).toMatchObject({
      text: "hello",
      target: privateReplyTarget,
    })
    expect(cancelled.recovery?.attachments).toHaveLength(1)
  })

  test("typed content with no destination is not merged under the batch's reply", () => {
    const uploading = begin(privateDraft(), "b1", privateReplyTarget)
    const cancelled = cancelBatch(setDraftText(uploading, "typed"))
    expect(cancelled.text).toBe("typed")
    expect(cancelled.replyDestination).toBeNull()
    expect(cancelled.recovery?.target).toEqual(privateReplyTarget)
  })

  test("returned content merges when the destination is the same", () => {
    const uploading = begin(privateDraft(), "b1", privateReplyTarget)
    const typed = setReplyDestination(
      setDraftText(uploading, "typed"),
      privateDestination,
    )
    const cancelled = cancelBatch(typed)
    expect(cancelled.text).toBe("hello\ntyped")
    expect(cancelled.recovery).toBeNull()
  })

  test("a release with no free recovery slot keeps both contents", () => {
    const occupied: ComposerDraft = {
      ...handedOff(privateDraft()),
      recovery: {
        text: "older",
        attachments: [],
        target: privateReplyTarget,
      },
    }
    const ended = releaseBatch(occupied, "b1", 0, { mayHaveBeenSent: true })
    expect(ended.recovery?.target).toEqual(privateReplyTarget)
    expect(ended.recovery?.text).toContain("older")
    expect(ended.recovery?.text).toContain("hello")
    expect(ended.recovery?.attachments).toHaveLength(1)
  })
})
