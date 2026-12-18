// @vitest-environment node
import { describe, expect, test, vi } from "vitest"
import {
  addLocalFiles,
  type ComposerBatchTarget,
  type ComposerDraft,
  type ComposerReplyDestination,
  type ComposerTarget,
  createComposerDraft,
  type LocalAttachment,
  removeAttachment,
  setDraftText,
} from "../composer-draft"
import {
  BEGIN_SEND_STATUSES,
  beginSend,
  confirmPart,
  isBatchUploaded,
  markHandedOff,
  markUploaded,
  markUploadProgress,
  markUploadStarted,
  resendRecovery,
} from "../composer-draft-send"
import {
  type ComposerDraftStorage,
  createComposerDraftStorage,
  DRAFT_MAX_AGE_MS,
  type DraftBackend,
  type DraftIdentity,
  decideDraftSave,
  draftFromRecord,
  draftKey,
  draftSaveResult,
  fileIdsOf,
  type PersistedEntry,
  recordFromDraft,
  SAVE_DRAFT_OUTCOMES,
  SAVE_RESULTS,
} from "../composer-draft-storage"

const target: ComposerTarget = { channel: "whatsapp", kind: "message" }
const alice: DraftIdentity = {
  userId: "u1",
  workspaceId: "w1",
  conversationId: "c1",
}

const createMemoryBackend = (): DraftBackend & {
  entries: Map<string, PersistedEntry>
  files: Map<string, File>
  writes: { entries: number; files: number }
  /** The stand-in's clear epoch, for tests that simulate another tab's clear. */
  epoch: { value: number }
} => {
  const entries = new Map<string, PersistedEntry>()
  const files = new Map<string, File>()
  const writes = { entries: 0, files: 0 }
  const epoch = { value: 0 }
  return {
    entries,
    files,
    writes,
    epoch,
    getEpoch: () => Promise.resolve(epoch.value),
    getDraft: (key) => {
      const entry = entries.get(key)
      if (!entry) {
        return Promise.resolve(undefined)
      }
      const held = new Map<string, File>()
      for (const id of fileIdsOf(entry.record)) {
        const stored = files.get(id)
        if (stored) {
          held.set(id, stored)
        }
      }
      return Promise.resolve({ entry, files: held })
    },
    getAllEntries: () => Promise.resolve([...entries.values()]),
    saveDraft: (entry, wanted, capBytes, savedEpoch) => {
      if (savedEpoch !== epoch.value) {
        return Promise.resolve(
          draftSaveResult(SAVE_DRAFT_OUTCOMES.stale, entry, undefined),
        )
      }
      const previous = entries.get(entry.key)
      const outcome = decideDraftSave({
        entry,
        previous,
        stored: [...entries.values()],
        heldFileIds: new Set([...wanted.keys()].filter((id) => files.has(id))),
        capBytes,
      })
      const result = draftSaveResult(outcome, entry, previous)
      if (outcome !== SAVE_DRAFT_OUTCOMES.written) {
        return Promise.resolve(result)
      }
      for (const [id, stored] of wanted) {
        if (!files.has(id)) {
          writes.files += 1
          files.set(id, stored)
        }
      }
      writes.entries += 1
      entries.set(entry.key, entry)
      for (const id of previous ? fileIdsOf(previous.record) : []) {
        if (!wanted.has(id)) {
          files.delete(id)
        }
      }
      return Promise.resolve(result)
    },
    deleteDraft: (key, guard) => {
      if (guard?.epoch !== undefined && guard.epoch !== epoch.value) {
        return Promise.resolve(true)
      }
      const entry = entries.get(key)
      if (
        entry &&
        guard?.expectedRevision !== undefined &&
        entry.revision !== guard.expectedRevision
      ) {
        return Promise.resolve(false)
      }
      entries.delete(key)
      for (const id of entry ? fileIdsOf(entry.record) : []) {
        files.delete(id)
      }
      return Promise.resolve(false)
    },
    sweepOrphanFiles: () => {
      const referenced = new Set(
        [...entries.values()].flatMap((entry) => [...fileIdsOf(entry.record)]),
      )
      for (const id of [...files.keys()]) {
        if (!referenced.has(id)) {
          files.delete(id)
        }
      }
      return Promise.resolve()
    },
    clear: () => {
      entries.clear()
      files.clear()
      epoch.value += 1
      return Promise.resolve(epoch.value)
    },
  }
}

const failingBackend = (): DraftBackend => {
  const fail = () => Promise.reject(new Error("storage unavailable"))
  return {
    getDraft: fail,
    getAllEntries: fail,
    saveDraft: fail,
    deleteDraft: fail,
    sweepOrphanFiles: fail,
    getEpoch: fail,
    clear: fail,
  }
}

const file = (name: string, size = 10): File =>
  new File([new Uint8Array(size)], name, { type: "image/png" })

const draftWith = (names: string[], text = ""): ComposerDraft =>
  setDraftText(
    addLocalFiles(
      createComposerDraft(),
      names.map((name) => file(name)),
      target,
    ).draft,
    text,
  )

const clock = (start = 1_000_000) => {
  const state = { now: start }
  return { state, now: () => state.now }
}

/** A storage whose session epoch is established: the backend is usable for what is saved from now on. */
const setup = async (backend: DraftBackend | null, extra = {}) => {
  const time = clock()
  const storage = createComposerDraftStorage({
    backend,
    now: time.now,
    ...extra,
  })
  await storage.load({ ...alice, conversationId: "probe" })
  return { storage, time }
}

/** Another tab's storage, with its session epoch established. */
const readyTab = async (
  backend: DraftBackend,
  now: () => number,
): Promise<ComposerDraftStorage> => {
  const tab = createComposerDraftStorage({ backend, now })
  await tab.load({ ...alice, conversationId: "probe" })
  return tab
}

const sendTarget: ComposerBatchTarget = {
  ...target,
  isReview: false,
  fields: {},
}

/** Uploaded and handed off, as the runner leaves the draft. */
const handedOff = (draft: ComposerDraft): ComposerDraft => {
  const result = beginSend(draft, "b1", sendTarget)
  if (result.status !== BEGIN_SEND_STATUSES.started) {
    throw new Error("send did not start")
  }
  const uploaded = (result.draft.batch?.attachments ?? [])
    .filter((item): item is LocalAttachment => item.kind === "local")
    .reduce(
      (current, item) => markUploaded(current, "b1", item.id, `up-${item.id}`),
      result.draft,
    )
  return markHandedOff(uploaded, "b1")
}

/**
 * A backend whose first `saveDraft` waits until `release()`, so a test can start
 * a later operation while an earlier save is still reading.
 */
const gatedBackend = () => {
  const inner = createMemoryBackend()
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let isArmed = true
  const backend: DraftBackend = {
    ...inner,
    saveDraft: async (entry, files, capBytes, epoch) => {
      if (isArmed) {
        isArmed = false
        await gate
      }
      return inner.saveDraft(entry, files, capBytes, epoch)
    },
  }
  return { backend, entries: inner.entries, release }
}

const startedDraft = (draft: ComposerDraft): ComposerDraft => {
  const result = beginSend(draft, "b1", sendTarget)
  if (result.status !== BEGIN_SEND_STATUSES.started) {
    throw new Error("send did not start")
  }
  return result.draft
}

const reload = async (
  storage: ComposerDraftStorage,
  identity = alice,
): Promise<ComposerDraft | null> => {
  const record = await storage.load(identity)
  return record ? draftFromRecord(record) : null
}

describe("an unchanged save", () => {
  test("keeps the stored revision, so the next clear really deletes", async () => {
    const backend = createMemoryBackend()
    const { storage, time } = await setup(backend)
    const record = recordFromDraft(setDraftText(draftWith(["a.png"]), "hi"))
    await storage.save(alice, record)
    time.state.now += 1000
    expect(await storage.save(alice, record)).toBe(SAVE_RESULTS.stored)
    expect(backend.writes.entries).toBe(1)
    time.state.now += 1000
    await storage.remove(alice)
    expect(backend.entries.size).toBe(0)
    expect(await reload(storage)).toBeNull()
  })

  test("a handed-off batch saved again while delivery is pending is deleted on confirmation", async () => {
    const backend = createMemoryBackend()
    const { storage, time } = await setup(backend)
    const record = recordFromDraft(handedOff(draftWith(["a.png"], "hi")))
    await storage.save(alice, record)
    time.state.now += 1000
    await storage.save(alice, record)
    time.state.now += 1000
    await storage.save(
      alice,
      recordFromDraft(setDraftText(createComposerDraft(), "")),
    )
    expect(backend.entries.size).toBe(0)
    expect(await reload(storage)).toBeNull()
  })
})

describe("the destination of content given back to the composer", () => {
  const privateReply: ComposerBatchTarget = {
    channel: "messenger",
    kind: "message",
    isReview: false,
    fields: {
      replyToMessageId: "comment-1",
      replyToMessageCreatedAt: new Date("2026-01-01T00:00:00Z"),
      isPrivateReply: true,
    },
  }

  test("a page reloaded during an upload brings the private reply target back", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const uploading = beginSend(draftWith(["a.png"], "hi"), "b1", privateReply)
    if (uploading.status !== BEGIN_SEND_STATUSES.started) {
      throw new Error("send did not start")
    }
    await storage.save(alice, recordFromDraft(uploading.draft))
    const restored = await reload(storage)
    expect(restored?.text).toBe("hi")
    expect(restored?.replyDestination).toEqual(privateReply.fields)
  })

  test("the target survives being saved and loaded as given back content", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const draft = {
      ...draftWith(["a.png"], "hi"),
      replyDestination: privateReply.fields as ComposerReplyDestination,
    }
    await storage.save(alice, recordFromDraft(draft))
    const restored = await reload(storage)
    expect(restored?.replyDestination?.isPrivateReply).toBe(true)
    expect(restored?.replyDestination?.replyToMessageId).toBe("comment-1")
  })

  const otherReply: ComposerReplyDestination = {
    replyToMessageId: "comment-2",
    replyToMessageCreatedAt: new Date("2026-01-02T00:00:00Z"),
    isPrivateReply: true,
  }

  test("a reload keeps what the agent typed under another destination and gives the batch back as a recovery", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const uploading = beginSend(draftWith(["a.png"], "hi"), "b1", privateReply)
    if (uploading.status !== BEGIN_SEND_STATUSES.started) {
      throw new Error("send did not start")
    }
    const typed = {
      ...setDraftText(uploading.draft, "typed"),
      replyDestination: otherReply,
    }
    await storage.save(alice, recordFromDraft(typed))
    const restored = await reload(storage)
    expect(restored?.text).toBe("typed")
    expect(restored?.replyDestination).toEqual(otherReply)
    expect(restored?.recovery?.text).toBe("hi")
    expect(restored?.recovery?.target).toEqual(privateReply)
  })

  test("a reload never releases a handed-off batch over a stored recovery", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const sending: ComposerDraft = {
      ...handedOff(draftWith(["a.png"], "batch")),
      recovery: { text: "older", attachments: [], target: privateReply },
    }
    await storage.save(alice, recordFromDraft(sending))
    const restored = await reload(storage)
    expect(restored?.recovery?.text).toContain("older")
    expect(restored?.recovery?.text).toContain("batch")
    expect(restored?.recovery?.attachments).toHaveLength(1)
  })

  test("a draft stored before the field existed still loads", () => {
    const stored = recordFromDraft(draftWith(["a.png"], "old"))
    const { replyDestination: _unused, ...withoutField } =
      stored as typeof stored & {
        replyDestination?: unknown
      }
    expect(draftFromRecord(withoutField).replyDestination).toBeNull()
  })
})

describe("saving and restoring", () => {
  test("text, files and library files come back in order after a reload", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const draft = setDraftText(draftWith(["a.png", "b.png"]), "hello")
    expect(await storage.save(alice, recordFromDraft(draft))).toBe(
      SAVE_RESULTS.stored,
    )
    const restored = await reload(storage)
    expect(restored?.text).toBe("hello")
    expect(restored?.attachments.map((item) => item.name)).toEqual([
      "a.png",
      "b.png",
    ])
    expect(restored?.attachments.map((item) => item.id)).toEqual(
      draft.attachments.map((item) => item.id),
    )
  })

  test("an editing draft keeps no upload id or progress", async () => {
    const { storage } = await setup(createMemoryBackend())
    const draft = draftWith(["a.png"])
    const withUpload: ComposerDraft = {
      ...draft,
      attachments: draft.attachments.map((item) =>
        item.kind === "local"
          ? { ...item, uploadId: "x", status: "uploaded", percent: 100 }
          : item,
      ),
    }
    await storage.save(alice, recordFromDraft(withUpload))
    const restored = await reload(storage)
    expect(restored?.attachments[0]).toMatchObject({
      status: "ready",
      uploadId: null,
      percent: 0,
    })
  })

  test("an emptied draft is deleted", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    await storage.save(alice, recordFromDraft(draftWith([], "hi")))
    expect(backend.entries.size).toBe(1)
    expect(
      await storage.save(alice, recordFromDraft(createComposerDraft())),
    ).toBe(SAVE_RESULTS.stored)
    expect(backend.entries.size).toBe(0)
    expect(await storage.load(alice)).toBeNull()
  })

  test("two saves in a row: the later one is what comes back", async () => {
    const { storage } = await setup(createMemoryBackend())
    await storage.save(alice, recordFromDraft(draftWith([], "first")))
    await storage.save(alice, recordFromDraft(draftWith([], "second")))
    expect((await reload(storage))?.text).toBe("second")
  })

  test("another conversation, workspace or user never sees the draft", async () => {
    const { storage } = await setup(createMemoryBackend())
    await storage.save(alice, recordFromDraft(draftWith([], "mine")))
    for (const other of [
      { ...alice, conversationId: "c2" },
      { ...alice, workspaceId: "w2" },
      { ...alice, userId: "u2" },
    ]) {
      expect(await storage.load(other)).toBeNull()
    }
    expect(
      new Set([draftKey(alice), draftKey({ ...alice, userId: "u2" })]).size,
    ).toBe(2)
  })
})

describe("operations apply in the order they were called", () => {
  test("a save that is still reading cannot overwrite a later remove", async () => {
    const { backend, entries, release } = gatedBackend()
    const { storage } = await setup(backend)
    const saving = storage.save(alice, recordFromDraft(draftWith(["a.png"])))
    const removing = storage.remove(alice)
    release()
    await Promise.all([saving, removing])
    expect(entries.size).toBe(0)
    expect(await storage.load(alice)).toBeNull()
  })

  test("a save that is still reading cannot survive a later clearAll", async () => {
    const { backend, entries, release } = gatedBackend()
    const { storage } = await setup(backend)
    const saving = storage.save(alice, recordFromDraft(draftWith(["a.png"])))
    const clearing = storage.clearAll()
    release()
    await Promise.all([saving, clearing])
    expect(entries.size).toBe(0)
    expect(storage.hasMemoryOnlyWork()).toBe(false)
  })

  test("a text-only save after a slow save with files wins", async () => {
    const { backend, release } = gatedBackend()
    const { storage } = await setup(backend)
    const first = storage.save(alice, recordFromDraft(draftWith(["a.png"])))
    const second = storage.save(alice, recordFromDraft(draftWith([], "later")))
    release()
    await Promise.all([first, second])
    const restored = await reload(storage)
    expect(restored?.text).toBe("later")
    expect(restored?.attachments).toEqual([])
  })

  test("a failed operation does not stop the ones after it", async () => {
    const inner = createMemoryBackend()
    let shouldFail = true
    const backend: DraftBackend = {
      ...inner,
      saveDraft: (entry, files, capBytes, epoch) =>
        shouldFail
          ? Promise.reject(new Error("quota"))
          : inner.saveDraft(entry, files, capBytes, epoch),
    }
    const { storage } = await setup(backend)
    expect(await storage.save(alice, recordFromDraft(draftWith([], "a")))).toBe(
      SAVE_RESULTS.memoryOnly,
    )
    shouldFail = false
    expect(await storage.save(alice, recordFromDraft(draftWith([], "b")))).toBe(
      SAVE_RESULTS.stored,
    )
    expect((await reload(storage))?.text).toBe("b")
  })
})

describe("expiry", () => {
  test("a draft older than 7 days is gone", async () => {
    const backend = createMemoryBackend()
    const { storage, time } = await setup(backend)
    await storage.save(alice, recordFromDraft(draftWith([], "old")))
    time.state.now += DRAFT_MAX_AGE_MS
    expect((await storage.load(alice))?.text).toBe("old")
    time.state.now += 1
    expect(await storage.load(alice)).toBeNull()
    expect(backend.entries.size).toBe(0)
  })

  test("purgeExpired removes only the old ones", async () => {
    const backend = createMemoryBackend()
    const { storage, time } = await setup(backend)
    await storage.save(alice, recordFromDraft(draftWith([], "old")))
    time.state.now += DRAFT_MAX_AGE_MS + 1
    await storage.save(
      { ...alice, conversationId: "c2" },
      recordFromDraft(draftWith([], "new")),
    )
    await storage.purgeExpired()
    expect([...backend.entries.keys()]).toEqual([
      draftKey({ ...alice, conversationId: "c2" }),
    ])
  })
})

describe("sweeps", () => {
  test("a sweep keeps a draft another tab refreshed after the snapshot", async () => {
    const inner = createMemoryBackend()
    const time = clock()
    const stale = draftWith(["a.png"], "old")
    await (await readyTab(inner, time.now)).save(alice, recordFromDraft(stale))
    time.state.now += DRAFT_MAX_AGE_MS + 1
    const backend: DraftBackend = {
      ...inner,
      getAllEntries: async () => {
        const snapshot = await inner.getAllEntries()
        // Another tab saves the same key after the snapshot was read.
        await (await readyTab(inner, time.now)).save(
          alice,
          recordFromDraft(draftWith(["b.png"], "fresh")),
        )
        return snapshot
      },
    }
    await createComposerDraftStorage({
      backend,
      now: time.now,
    }).purgeExpired()
    const kept = inner.entries.get(draftKey(alice))
    expect(kept?.record.text).toBe("fresh")
    expect(inner.files.size).toBe(1)
  })
})

describe("cap and unavailable storage", () => {
  test("over 200 MB of files the draft stays in memory only", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend, { capBytes: 25 })
    expect(
      await storage.save(alice, recordFromDraft(draftWith(["a.png", "b.png"]))),
    ).toBe(SAVE_RESULTS.stored)
    const other = { ...alice, conversationId: "c2" }
    expect(
      await storage.save(other, recordFromDraft(draftWith(["c.png"]))),
    ).toBe(SAVE_RESULTS.memoryOnly)
    expect(storage.hasMemoryOnlyWork()).toBe(true)
    expect(backend.entries.has(draftKey(other))).toBe(false)
    expect((await reload(storage, other))?.attachments).toHaveLength(1)
  })

  test("an over-cap save does not leave an older stored copy behind", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend, { capBytes: 25 })
    await storage.save(alice, recordFromDraft(draftWith(["a.png"])))
    await storage.save(
      alice,
      recordFromDraft(draftWith(["a.png", "b.png", "c.png"])),
    )
    expect(backend.entries.size).toBe(0)
    expect((await reload(storage))?.attachments).toHaveLength(3)
  })

  test("text-only drafts are not counted against the cap", async () => {
    const { storage } = await setup(createMemoryBackend(), { capBytes: 0 })
    expect(
      await storage.save(alice, recordFromDraft(draftWith([], "hi"))),
    ).toBe(SAVE_RESULTS.stored)
  })

  test("without IndexedDB everything stays in memory", async () => {
    const { storage } = await setup(null)
    expect(
      await storage.save(alice, recordFromDraft(draftWith(["a.png"], "hi"))),
    ).toBe(SAVE_RESULTS.memoryOnly)
    expect(storage.hasMemoryOnlyWork()).toBe(true)
    expect((await reload(storage))?.text).toBe("hi")
    await storage.clearAll()
    expect(storage.hasMemoryOnlyWork()).toBe(false)
  })

  test("a storage error falls back to memory instead of throwing", async () => {
    const { storage } = await setup(failingBackend())
    expect(
      await storage.save(alice, recordFromDraft(draftWith([], "hi"))),
    ).toBe(SAVE_RESULTS.memoryOnly)
    expect((await reload(storage))?.text).toBe("hi")
    await expect(storage.clearAll()).resolves.toBeUndefined()
    await expect(storage.discardOtherUsers("u9")).resolves.toBeUndefined()
  })

  test("a saved draft clears the memory copy", async () => {
    const { storage } = await setup(createMemoryBackend(), { capBytes: 5 })
    await storage.save(alice, recordFromDraft(draftWith(["a.png"])))
    expect(storage.hasMemoryOnlyWork()).toBe(true)
    await storage.save(alice, recordFromDraft(draftWith([], "text only")))
    expect(storage.hasMemoryOnlyWork()).toBe(false)
  })
})

describe("clearing", () => {
  test("sign-out clears every draft", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend, { capBytes: 5 })
    await storage.save(alice, recordFromDraft(draftWith([], "a")))
    await storage.save(
      { ...alice, conversationId: "c2" },
      recordFromDraft(draftWith(["x.png"])),
    )
    await storage.clearAll()
    expect(backend.entries.size).toBe(0)
    expect(storage.hasMemoryOnlyWork()).toBe(false)
    expect(await storage.load(alice)).toBeNull()
  })

  test("a different user opening the Inbox removes the others' drafts", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    await storage.save(alice, recordFromDraft(draftWith([], "alice")))
    const bob = { ...alice, userId: "u2" }
    await storage.save(bob, recordFromDraft(draftWith([], "bob")))
    await storage.discardOtherUsers("u2")
    expect(await storage.load(alice)).toBeNull()
    expect((await storage.load(bob))?.text).toBe("bob")
  })
})

describe("a message with files is kept until confirmed", () => {
  test("reload before the confirmation: asks, and reuses the upload ids", async () => {
    const { storage } = await setup(createMemoryBackend())
    const sending = setDraftText(handedOff(draftWith(["a.png"], "hi")), "next")
    await storage.save(alice, recordFromDraft(sending))
    const restored = (await reload(storage)) as ComposerDraft
    expect(restored.batch).toBeNull()
    expect(restored.text).toBe("next")
    expect(restored.attachments).toEqual([])
    expect(restored.recovery?.text).toBe("hi")
    const [file0] = restored.recovery?.attachments ?? []
    expect(file0).toMatchObject({
      status: "uploaded",
      uploadId: expect.any(String),
    })
  })

  test("the captured target survives a reload so Send again can reuse it", async () => {
    const { storage } = await setup(createMemoryBackend())
    const sending = handedOff(draftWith(["a.png"], "hi"))
    await storage.save(alice, recordFromDraft(sending))
    const record = await storage.load(alice)
    expect(record?.batch?.target).toEqual(sendTarget)
  })

  test("a reload halfway brings back only the unconfirmed parts", async () => {
    const { storage } = await setup(createMemoryBackend())
    const sending = handedOff(draftWith(["a.png", "b.png"], "hi"))
    expect(sending.batch?.parts).toHaveLength(3)
    const halfway = confirmPart(confirmPart(sending, "b1", 0), "b1", 1)
    await storage.save(alice, recordFromDraft(halfway))
    const restored = (await reload(storage)) as ComposerDraft
    expect(restored.recovery?.text).toBe("")
    expect(restored.recovery?.attachments.map((item) => item.name)).toEqual([
      "b.png",
    ])
  })

  test("the last confirmation deletes the record", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    let draft = handedOff(draftWith(["a.png"]))
    await storage.save(alice, recordFromDraft(draft))
    expect(backend.entries.size).toBe(1)
    draft = confirmPart(draft, "b1", 0)
    await storage.save(alice, recordFromDraft(draft))
    expect(backend.entries.size).toBe(0)
  })

  test("reload during upload (not handed off) is safe: files and text return", async () => {
    const { storage } = await setup(createMemoryBackend())
    const uploading = setDraftText(
      startedDraft(draftWith(["a.png"], "hi")),
      "typed",
    )
    expect(isBatchUploaded(uploading)).toBe(false)
    await storage.save(alice, recordFromDraft(uploading))
    const restored = (await reload(storage)) as ComposerDraft
    expect(restored.recovery).toBeNull()
    expect(restored.text).toBe("hi\ntyped")
    expect(restored.attachments).toHaveLength(1)
    expect(restored.phase).toBe("editing")
  })

  test("a private reply reloads and Send again stays a private reply", async () => {
    const { storage } = await setup(createMemoryBackend())
    const privateReply: ComposerBatchTarget = {
      channel: "whatsapp",
      kind: "message",
      isReview: false,
      fields: { isPrivateReply: true, replyToMessageId: "m7" },
    }
    const started = beginSend(draftWith(["a.png"], "hi"), "b1", privateReply)
    if (started.status !== BEGIN_SEND_STATUSES.started) {
      throw new Error("send did not start")
    }
    const sending = markHandedOff(
      (started.draft.batch?.attachments ?? [])
        .filter((item): item is LocalAttachment => item.kind === "local")
        .reduce(
          (current, item) => markUploaded(current, "b1", item.id, "up"),
          started.draft,
        ),
      "b1",
    )
    await storage.save(alice, recordFromDraft(sending))
    const restored = (await reload(storage)) as ComposerDraft
    expect(restored.recovery?.target).toEqual(privateReply)
    const again = resendRecovery(restored, "b2")
    expect(again.status === "started" && again.draft.batch?.target).toEqual(
      privateReply,
    )
  })

  test("a pending recovery survives another reload", async () => {
    const { storage } = await setup(createMemoryBackend())
    const sending = handedOff(draftWith(["a.png"], "hi"))
    await storage.save(alice, recordFromDraft(sending))
    const first = (await reload(storage)) as ComposerDraft
    await storage.save(alice, recordFromDraft(first))
    const second = (await reload(storage)) as ComposerDraft
    expect(second.recovery?.text).toBe("hi")
  })
})

describe("files are stored once, apart from the draft record", () => {
  test("the entry holds ids only and the files sit in their own store", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const draft = draftWith(["a.png", "b.png"], "hello")
    await storage.save(alice, recordFromDraft(draft))
    const [entry] = [...backend.entries.values()]
    expect(JSON.stringify(entry.record)).not.toContain("File")
    expect([...backend.files.keys()].sort()).toEqual(
      draft.attachments.map((attachment) => attachment.id).sort(),
    )
    const restored = await reload(storage)
    expect(
      restored?.attachments.map((item) =>
        item.kind === "local" ? item.file.name : null,
      ),
    ).toEqual(["a.png", "b.png"])
  })

  test("a progress tick writes nothing", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const begun = startedDraft(draftWith(["a.png"]))
    const [first] = begun.batch?.attachments ?? []
    const started = markUploadStarted(begun, "b1", first.id)
    await storage.save(alice, recordFromDraft(started))
    const before = { ...backend.writes }
    const ticked = markUploadProgress(started, "b1", first.id, 40)
    expect(ticked).not.toBe(started)
    await storage.save(alice, recordFromDraft(ticked))
    expect(backend.writes).toEqual(before)
  })

  test("a text change writes the entry but no file again", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const draft = draftWith(["a.png"], "a")
    await storage.save(alice, recordFromDraft(draft))
    const before = { ...backend.writes }
    await storage.save(alice, recordFromDraft(setDraftText(draft, "ab")))
    expect(backend.writes).toEqual({
      entries: before.entries + 1,
      files: before.files,
    })
  })

  test("a file the record no longer refers to is removed", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const draft = draftWith(["a.png", "b.png"])
    await storage.save(alice, recordFromDraft(draft))
    const [kept, dropped] = draft.attachments
    await storage.save(
      alice,
      recordFromDraft(removeAttachment(draft, dropped.id)),
    )
    expect([...backend.files.keys()]).toEqual([kept.id])
  })

  test("removing a draft, or emptying it, removes its files", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    await storage.save(alice, recordFromDraft(draftWith(["a.png"])))
    await storage.remove(alice)
    expect(backend.files.size).toBe(0)
    await storage.save(alice, recordFromDraft(draftWith(["b.png"])))
    await storage.save(alice, recordFromDraft(createComposerDraft()))
    expect(backend.files.size).toBe(0)
  })

  test("an expired draft's files go with it", async () => {
    const backend = createMemoryBackend()
    const { storage, time } = await setup(backend)
    await storage.save(alice, recordFromDraft(draftWith(["a.png"])))
    time.state.now += DRAFT_MAX_AGE_MS + 1
    await storage.purgeExpired()
    expect(backend.entries.size).toBe(0)
    expect(backend.files.size).toBe(0)
  })

  test("an expired read does not delete a draft another tab saved meanwhile", async () => {
    const inner = createMemoryBackend()
    const { storage, time } = await setup(inner)
    await storage.save(alice, recordFromDraft(draftWith(["a.png"])))
    time.state.now += DRAFT_MAX_AGE_MS + 1
    const otherTab = createComposerDraftStorage({
      backend: inner,
      now: () => time.state.now,
    })
    const fresh = draftWith(["b.png"], "fresh")
    const racing: DraftBackend = {
      ...inner,
      getDraft: async (key) => {
        const read = await inner.getDraft(key)
        await otherTab.save(alice, recordFromDraft(fresh))
        return read
      },
    }
    const reader = createComposerDraftStorage({
      backend: racing,
      now: () => time.state.now,
    })
    expect(await reader.load(alice)).toBeNull()
    expect(await reload(otherTab)).not.toBeNull()
    expect(inner.entries.size).toBe(1)
    expect(inner.files.size).toBe(1)
  })

  test("purgeExpired sweeps a file no entry refers to", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    backend.files.set("stray", file("stray.png"))
    await storage.purgeExpired()
    expect(backend.files.size).toBe(0)
  })

  test("the sweep never deletes a file an entry refers to", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const draft = draftWith(["a.png"])
    await storage.save(alice, recordFromDraft(draft))
    backend.files.set("stray", file("stray.png"))
    await storage.purgeExpired()
    expect([...backend.files.keys()]).toEqual([draft.attachments[0].id])
  })

  test("a save writes only the missing files and drops the unreferenced ones", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const draft = draftWith(["a.png", "b.png"])
    await storage.save(alice, recordFromDraft(draft))
    const [first, second] = draft.attachments
    const next = removeAttachment(draft, first.id)
    const grown = addLocalFiles(next, [file("c.png")], target).draft
    const before = { ...backend.writes }
    await storage.save(alice, recordFromDraft(grown))
    expect(backend.writes.files).toBe(before.files + 1)
    expect([...backend.files.keys()].sort()).toEqual(
      grown.attachments.map((item) => item.id).sort(),
    )
    expect(backend.files.has(first.id)).toBe(false)
    expect(backend.files.has(second.id)).toBe(true)
  })

  test("a save re-writes a file another tab deleted meanwhile", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const draft = draftWith(["a.png"])
    await storage.save(alice, recordFromDraft(draft))
    backend.files.clear()
    await storage.save(alice, recordFromDraft(setDraftText(draft, "more")))
    const restored = await reload(storage)
    expect(restored?.text).toBe("more")
    expect(restored?.attachments).toHaveLength(1)
  })

  test("clearAll empties both stores", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    await storage.save(alice, recordFromDraft(draftWith(["a.png"])))
    await storage.clearAll()
    expect(backend.entries.size).toBe(0)
    expect(backend.files.size).toBe(0)
  })

  test("a draft with one file missing keeps its text and the other files", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const draft = draftWith(["a.png", "b.png"], "hello")
    await storage.save(alice, recordFromDraft(draft))
    const [lost, kept] = draft.attachments
    backend.files.delete(lost.id)
    const restored = await reload(storage)
    expect(restored?.text).toBe("hello")
    expect(restored?.attachments.map((item) => item.id)).toEqual([kept.id])
  })

  test("a handed-off batch whose only file is missing leaves no empty recovery", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    await storage.save(alice, recordFromDraft(handedOff(draftWith(["a.png"]))))
    backend.files.clear()
    const restored = (await reload(storage)) as ComposerDraft
    expect(restored.batch).toBeNull()
    expect(restored.recovery).toBeNull()
  })

  test("a recovery whose only file is missing is dropped", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    await storage.save(alice, recordFromDraft(handedOff(draftWith(["a.png"]))))
    const recovering = (await reload(storage)) as ComposerDraft
    await storage.save(alice, recordFromDraft(recovering))
    expect(recovering.recovery?.attachments).toHaveLength(1)
    backend.files.clear()
    const restored = (await reload(storage)) as ComposerDraft
    expect(restored.recovery).toBeNull()
  })

  test("a recovery keeps its text when its file is missing", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    await storage.save(
      alice,
      recordFromDraft(handedOff(draftWith(["a.png"], "hi"))),
    )
    backend.files.clear()
    const restored = (await reload(storage)) as ComposerDraft
    expect(restored.recovery?.text).toBe("hi")
    expect(restored.recovery?.attachments).toEqual([])
  })
})

describe("another tab changes the draft behind this tab", () => {
  test("a save writes again after another tab deleted the stored draft", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const record = recordFromDraft(draftWith(["a.png"], "hi"))
    await storage.save(alice, record)
    // Another tab discards it.
    const other = await readyTab(backend, () => 1)
    await other.load(alice)
    await other.remove(alice)
    expect(backend.entries.size).toBe(0)
    await storage.save(alice, record)
    expect(backend.entries.get(draftKey(alice))?.record.text).toBe("hi")
    expect(backend.files.size).toBe(1)
  })

  test("a save writes again after another tab replaced the stored draft", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const record = recordFromDraft(draftWith([], "mine"))
    await storage.save(alice, record)
    await (await readyTab(backend, () => 1)).save(
      alice,
      recordFromDraft(draftWith([], "theirs")),
    )
    await storage.save(alice, record)
    expect(backend.entries.get(draftKey(alice))?.record.text).toBe("mine")
  })

  test("an unchanged record writes nothing, a progress tick included", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const draft = draftWith(["a.png"], "hi")
    await storage.save(alice, recordFromDraft(draft))
    const before = { ...backend.writes }
    await storage.save(alice, recordFromDraft(draft))
    expect(backend.writes).toEqual(before)
  })

  test("a file missing from the store is written even when the record is unchanged", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const draft = draftWith(["a.png"])
    await storage.save(alice, recordFromDraft(draft))
    backend.files.clear()
    await storage.save(alice, recordFromDraft(draft))
    expect(backend.files.size).toBe(1)
  })

  test("two tabs cannot both fit under the cap: the check runs in the write", async () => {
    const backend = createMemoryBackend()
    const options = { capBytes: 25 }
    const tabA = (await setup(backend, options)).storage
    const tabB = (await setup(backend, options)).storage
    const other = { ...alice, conversationId: "c2" }
    const [a, b] = await Promise.all([
      tabA.save(alice, recordFromDraft(draftWith(["a.png", "b.png"]))),
      tabB.save(other, recordFromDraft(draftWith(["c.png", "d.png"]))),
    ])
    expect([a, b].sort()).toEqual(
      [SAVE_RESULTS.memoryOnly, SAVE_RESULTS.stored].sort(),
    )
    const total = [...backend.entries.values()].reduce(
      (sum, entry) => sum + entry.bytes,
      0,
    )
    expect(total).toBeLessThanOrEqual(25)
  })

  test("load reads the entry and its files in one read", async () => {
    const inner = createMemoryBackend()
    const { storage } = await setup(inner)
    await storage.save(alice, recordFromDraft(draftWith(["a.png"], "hi")))
    const reads: string[] = []
    const spying: DraftBackend = {
      ...inner,
      getDraft: (key) => {
        reads.push(key)
        return inner.getDraft(key)
      },
    }
    const reader = createComposerDraftStorage({ backend: spying, now: () => 1 })
    expect((await reader.load(alice))?.attachments).toHaveLength(1)
    expect(reads).toEqual([draftKey(alice)])
  })

  test("a save asked before another tab's clear is dropped, and so is every one asked after", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const record = recordFromDraft(draftWith([], "old account"))
    const asked = storage.save(alice, record)
    storage.invalidate()
    expect(await asked).toBe(SAVE_RESULTS.discarded)
    expect(backend.entries.size).toBe(0)
    expect(await storage.save(alice, record)).toBe(SAVE_RESULTS.discarded)
    expect(backend.entries.size).toBe(0)
  })

  test("an invalidated tab never reaches the backend again", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    await storage.save(alice, recordFromDraft(draftWith([], "kept")))
    const touched = vi.fn()
    const watch =
      <Args extends unknown[], Result>(call: (...args: Args) => Result) =>
      (...args: Args): Result => {
        touched()
        return call(...args)
      }
    const watched: DraftBackend = {
      getDraft: watch(backend.getDraft),
      getAllEntries: watch(backend.getAllEntries),
      saveDraft: watch(backend.saveDraft),
      deleteDraft: watch(backend.deleteDraft),
      sweepOrphanFiles: watch(backend.sweepOrphanFiles),
      getEpoch: watch(backend.getEpoch),
      clear: watch(backend.clear),
    }
    const { storage: watchedStorage } = await setup(watched)
    // The epoch is read when the storage starts: only later calls count.
    await new Promise((resolve) => setTimeout(resolve, 0))
    touched.mockClear()
    watchedStorage.invalidate()

    expect(
      await watchedStorage.save(alice, recordFromDraft(draftWith([], "x"))),
    ).toBe(SAVE_RESULTS.discarded)
    expect(await watchedStorage.load(alice)).toBeNull()
    await watchedStorage.remove(alice)
    await watchedStorage.discardOtherUsers("someone")
    await watchedStorage.purgeExpired()

    expect(touched).not.toHaveBeenCalled()
    expect(backend.entries.size).toBe(1)
  })

  test("invalidate tells the listeners once, however often it is called", async () => {
    const { storage } = await setup(createMemoryBackend())
    const invalidated = vi.fn()
    storage.onInvalidated(invalidated)

    storage.invalidate()
    storage.invalidate()

    expect(invalidated).toHaveBeenCalledTimes(1)
  })

  test("clearAll drops the saves asked before it", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const asked = storage.save(alice, recordFromDraft(draftWith([], "x")))
    await storage.clearAll()
    expect(await asked).toBe(SAVE_RESULTS.discarded)
    expect(backend.entries.size).toBe(0)
  })

  test("a load asked before a clear from another tab returns nothing", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    await storage.save(alice, recordFromDraft(draftWith([], "old account")))
    const asked = storage.load(alice)
    storage.invalidate()
    expect(await asked).toBeNull()
  })

  test("a save asked after another tab's clear but before its broadcast is discarded and invalidates the tab", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    const invalidated = vi.fn()
    storage.onInvalidated(invalidated)
    await storage.save(alice, recordFromDraft(draftWith([], "old")))
    // Another tab clears; this tab has not heard of it yet.
    await backend.clear()
    const record = recordFromDraft(draftWith([], "old account again"))
    expect(await storage.save(alice, record)).toBe(SAVE_RESULTS.discarded)
    expect(backend.entries.size).toBe(0)
    // The refusal is proof of the missed clear: nothing is written any more,
    // and the tab is told once.
    expect(await storage.save(alice, record)).toBe(SAVE_RESULTS.discarded)
    expect(backend.entries.size).toBe(0)
    expect(invalidated).toHaveBeenCalledTimes(1)
  })

  test("a clear here moves the epoch the saves carry on, so later saves are kept", async () => {
    const backend = createMemoryBackend()
    const { storage } = await setup(backend)
    await storage.save(alice, recordFromDraft(draftWith([], "a")))
    await storage.clearAll()
    expect(backend.epoch.value).toBe(1)
    expect(await storage.save(alice, recordFromDraft(draftWith([], "b")))).toBe(
      SAVE_RESULTS.stored,
    )
    expect(backend.entries.size).toBe(1)
  })

  test("a tab whose first epoch read failed never adopts a later epoch: its draft stays in memory", async () => {
    const inner = createMemoryBackend()
    let failures = 2
    const backend: DraftBackend = {
      ...inner,
      getEpoch: () =>
        failures-- > 0
          ? Promise.reject(new Error("storage unavailable"))
          : inner.getEpoch(),
    }
    const { storage } = await setup(backend)
    // The draft is typed while the storage cannot be read: it lives in memory.
    expect(
      await storage.save(alice, recordFromDraft(draftWith([], "old"))),
    ).toBe(SAVE_RESULTS.memoryOnly)
    // Another tab signs out; this tab never heard of it. Storage recovers.
    await inner.clear()

    const result = await storage.save(
      alice,
      recordFromDraft(draftWith([], "old again")),
    )

    expect(result).toBe(SAVE_RESULTS.memoryOnly)
    expect(inner.entries.size).toBe(0)
    expect(storage.hasMemoryOnlyWork()).toBe(true)
  })

  test("the time does not matter: a clock moved back keeps every save", async () => {
    const backend = createMemoryBackend()
    const { storage, time } = await setup(backend)
    await storage.clearAll()
    time.state.now -= 10 * 24 * 60 * 60 * 1000
    expect(await storage.save(alice, recordFromDraft(draftWith([], "x")))).toBe(
      SAVE_RESULTS.stored,
    )
    expect(backend.entries.size).toBe(1)
  })

  test("the clear generation moves with a clear here and with the first invalidation", async () => {
    const { storage } = await setup(createMemoryBackend())
    const before = storage.clearGeneration()
    await storage.clearAll()
    expect(storage.clearGeneration()).toBe(before + 1)
    storage.invalidate()
    expect(storage.clearGeneration()).toBe(before + 2)
    storage.invalidate()
    expect(storage.clearGeneration()).toBe(before + 2)
  })

  test("a save in flight that falls back to memory after a clear keeps nothing", async () => {
    const inner = createMemoryBackend()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const failing: DraftBackend = {
      ...inner,
      saveDraft: async () => {
        await gate
        throw new Error("quota")
      },
    }
    const { storage } = await setup(failing)
    const asked = storage.save(alice, recordFromDraft(draftWith([], "old")))
    await Promise.resolve()
    storage.invalidate()
    release()
    expect(await asked).toBe(SAVE_RESULTS.discarded)
    expect(storage.hasMemoryOnlyWork()).toBe(false)
    expect(await storage.load(alice)).toBeNull()
  })
})

describe("the backend is usable only once the session epoch is established", () => {
  const record = () => recordFromDraft(draftWith([], "mine"))

  test("content saved while the epoch read is pending stays memory-only, even when a clear the tab missed makes the delayed read return the new epoch", async () => {
    const inner = createMemoryBackend()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const backend: DraftBackend = {
      ...inner,
      getEpoch: async () => {
        await gate
        return inner.getEpoch()
      },
    }
    const storage = createComposerDraftStorage({ backend, now: () => 1 })
    const saving = storage.save(alice, record())
    // Another tab signs out; this tab misses the broadcast.
    await inner.clear()
    release()
    expect(await saving).toBe(SAVE_RESULTS.memoryOnly)
    expect(inner.entries.size).toBe(0)
    expect(storage.hasMemoryOnlyWork()).toBe(true)
    // Later saves of that key stay memory-only too.
    expect(await storage.save(alice, record())).toBe(SAVE_RESULTS.memoryOnly)
    expect(inner.entries.size).toBe(0)
  })

  test("a failed epoch read makes the tab pure memory: nothing is restored from, written to or claimed deleted on the disk", async () => {
    const inner = createMemoryBackend()
    await (await readyTab(inner, () => 1)).save(alice, record())
    const backend: DraftBackend = {
      ...inner,
      getEpoch: () => Promise.reject(new Error("no epoch")),
    }
    const storage = createComposerDraftStorage({ backend, now: () => 1 })
    expect(await storage.load(alice)).toBeNull()
    // Emptied or sent: the disk copy cannot be deleted, so it is not "stored".
    expect(
      await storage.save(alice, recordFromDraft(createComposerDraft())),
    ).toBe(SAVE_RESULTS.memoryOnly)
    expect(inner.entries.size).toBe(1)
    expect(await storage.save(alice, record())).toBe(SAVE_RESULTS.memoryOnly)
    expect(storage.hasMemoryOnlyWork()).toBe(true)
    expect(inner.entries.get(draftKey(alice))?.record.text).toBe("mine")
  })

  test("a failed epoch read is retried while the tab has no content, and then the tab is normal", async () => {
    const inner = createMemoryBackend()
    await (await readyTab(inner, () => 1)).save(alice, record())
    let reads = 0
    const backend: DraftBackend = {
      ...inner,
      getEpoch: () =>
        ++reads === 1
          ? Promise.reject(new Error("no epoch"))
          : inner.getEpoch(),
    }
    const storage = createComposerDraftStorage({ backend, now: () => 1 })
    expect((await storage.load(alice))?.text).toBe("mine")
    expect(await storage.save(alice, record())).toBe(SAVE_RESULTS.stored)
    expect(storage.hasMemoryOnlyWork()).toBe(false)
  })

  test("a failed epoch read is not retried once the tab holds content", async () => {
    const inner = createMemoryBackend()
    let reads = 0
    const backend: DraftBackend = {
      ...inner,
      getEpoch: () =>
        ++reads === 1
          ? Promise.reject(new Error("no epoch"))
          : inner.getEpoch(),
    }
    const storage = createComposerDraftStorage({ backend, now: () => 1 })
    expect(await storage.save(alice, record())).toBe(SAVE_RESULTS.memoryOnly)
    await storage.load({ ...alice, conversationId: "other" })
    expect(reads).toBe(1)
    expect(await storage.save(alice, record())).toBe(SAVE_RESULTS.memoryOnly)
    expect(inner.entries.size).toBe(0)
  })
})

describe("provenance of content and of reads the disk could not serve", () => {
  const record = (text = "mine") => recordFromDraft(draftWith([], text))

  test("an edit noted while the epoch read is pending stays memory-only even when its save comes after the read and a missed clear", async () => {
    const inner = createMemoryBackend()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const backend: DraftBackend = {
      ...inner,
      getEpoch: async () => {
        await gate
        return inner.getEpoch()
      },
    }
    const storage = createComposerDraftStorage({ backend, now: () => 1 })
    // The composer accepted the text now; the runner saves it only later.
    storage.noteEdit(alice.conversationId)
    await inner.clear()
    release()
    await storage.load({ ...alice, conversationId: "other" })

    expect(await storage.save(alice, record("old"))).toBe(
      SAVE_RESULTS.memoryOnly,
    )
    expect(inner.entries.size).toBe(0)
    expect(storage.hasMemoryOnlyWork()).toBe(true)
  })

  test("an edit noted once the epoch is known is stored", async () => {
    const inner = createMemoryBackend()
    const storage = await readyTab(inner, () => 1)
    storage.noteEdit(alice.conversationId)
    expect(await storage.save(alice, record())).toBe(SAVE_RESULTS.stored)
  })

  test("an edit noted counts as content: a failed epoch read is not retried", async () => {
    const inner = createMemoryBackend()
    let reads = 0
    const backend: DraftBackend = {
      ...inner,
      getEpoch: () =>
        ++reads === 1
          ? Promise.reject(new Error("no epoch"))
          : inner.getEpoch(),
    }
    const storage = createComposerDraftStorage({ backend, now: () => 1 })
    storage.noteEdit(alice.conversationId)
    await storage.load({ ...alice, conversationId: "other" })
    expect(reads).toBe(1)
  })

  test("a key loaded while the disk was unusable never overwrites the disk copy that was not read", async () => {
    const inner = createMemoryBackend()
    await (await readyTab(inner, () => 1)).save(alice, record("on disk"))
    let reads = 0
    const backend: DraftBackend = {
      ...inner,
      getEpoch: () =>
        ++reads <= 2 ? Promise.reject(new Error("no epoch")) : inner.getEpoch(),
    }
    const storage = createComposerDraftStorage({ backend, now: () => 1 })
    expect(await storage.load(alice)).toBeNull()
    // A later operation retries the read (the tab has no content) and succeeds.
    await storage.load({ ...alice, conversationId: "other" })
    expect(reads).toBe(3)

    expect(await storage.save(alice, record("typed after"))).toBe(
      SAVE_RESULTS.memoryOnly,
    )
    expect(inner.entries.get(draftKey(alice))?.record.text).toBe("on disk")
  })

  test("a key whose disk read threw never overwrites the disk copy", async () => {
    const inner = createMemoryBackend()
    await (await readyTab(inner, () => 1)).save(alice, record("on disk"))
    const backend: DraftBackend = {
      ...inner,
      getDraft: () => Promise.reject(new Error("read failed")),
    }
    const storage = createComposerDraftStorage({ backend, now: () => 1 })
    expect(await storage.load(alice)).toBeNull()
    expect(await storage.save(alice, record("typed after"))).toBe(
      SAVE_RESULTS.memoryOnly,
    )
    expect(inner.entries.get(draftKey(alice))?.record.text).toBe("on disk")
  })
})

describe("a delete the disk refused", () => {
  const record = (text = "sent text") => recordFromDraft(draftWith([], text))

  const withFailingDelete = async () => {
    const inner = createMemoryBackend()
    const control = { isFailing: false }
    const backend: DraftBackend = {
      ...inner,
      deleteDraft: (key, guard) =>
        control.isFailing
          ? Promise.reject(new Error("delete failed"))
          : inner.deleteDraft(key, guard),
    }
    const { storage } = await setup(backend)
    return { inner, control, storage }
  }

  test("emptying reports memoryOnly, load does not restore the removed text, and a later operation deletes it", async () => {
    const { inner, control, storage } = await withFailingDelete()
    expect(await storage.save(alice, record())).toBe(SAVE_RESULTS.stored)
    control.isFailing = true

    expect(
      await storage.save(alice, recordFromDraft(createComposerDraft())),
    ).toBe(SAVE_RESULTS.memoryOnly)
    expect(storage.hasMemoryOnlyWork()).toBe(true)
    expect(await storage.load(alice)).toBeNull()
    expect(inner.entries.size).toBe(1)

    control.isFailing = false
    expect(await storage.load(alice)).toBeNull()
    expect(inner.entries.size).toBe(0)
    expect(storage.hasMemoryOnlyWork()).toBe(false)
  })

  test("a failed remove keeps the tombstone until a delete succeeds", async () => {
    const { inner, control, storage } = await withFailingDelete()
    await storage.save(alice, record())
    control.isFailing = true
    await storage.remove(alice)
    expect(storage.hasMemoryOnlyWork()).toBe(true)
    expect(await storage.load(alice)).toBeNull()

    control.isFailing = false
    await storage.purgeExpired()
    expect(inner.entries.size).toBe(0)
    expect(storage.hasMemoryOnlyWork()).toBe(false)
  })

  test("a tombstone never deletes a draft another tab saved after the refused delete", async () => {
    const inner = createMemoryBackend()
    const control = { isFailing: false }
    const backend: DraftBackend = {
      ...inner,
      deleteDraft: (key, guard) =>
        control.isFailing
          ? Promise.reject(new Error("delete failed"))
          : inner.deleteDraft(key, guard),
    }
    const tabA = createComposerDraftStorage({ backend, now: () => 1 })
    const tabB = await readyTab(inner, () => 2)
    await tabA.save(alice, record("old"))
    control.isFailing = true
    await tabA.remove(alice)
    expect(tabA.hasMemoryOnlyWork()).toBe(true)

    await tabB.save(alice, record("fresh"))
    control.isFailing = false
    await tabA.purgeExpired()

    expect(inner.entries.get(draftKey(alice))?.record.text).toBe("fresh")
    expect(tabA.hasMemoryOnlyWork()).toBe(false)
  })

  /** A backend whose delete, read and save can fail, and whose delete can run code first. */
  const controlled = () => {
    const inner = createMemoryBackend()
    const control = {
      isDeleteFailing: false,
      isReadFailing: false,
      isSaveFailing: false,
      onDelete: undefined as (() => Promise<void>) | undefined,
      deleteGuards: [] as Array<string | undefined>,
    }
    const backend: DraftBackend = {
      ...inner,
      saveDraft: (...args) =>
        control.isSaveFailing
          ? Promise.reject(new Error("save failed"))
          : inner.saveDraft(...args),
      getDraft: (key) =>
        control.isReadFailing
          ? Promise.reject(new Error("read failed"))
          : inner.getDraft(key),
      deleteDraft: async (key, guard) => {
        control.deleteGuards.push(guard?.expectedRevision)
        await control.onDelete?.()
        if (control.isDeleteFailing) {
          throw new Error("delete failed")
        }
        return inner.deleteDraft(key, guard)
      },
    }
    return { inner, control, backend }
  }

  test("a tab that never knew the disk copy does not delete another tab's draft once the disk answers again", async () => {
    const { inner, control, backend } = controlled()
    const tabA = createComposerDraftStorage({ backend, now: () => 1 })
    const tabB = await readyTab(inner, () => 2)
    await tabA.load({ ...alice, conversationId: "probe" })
    // A could not write its draft: it stays in memory, the revision is unknown.
    control.isSaveFailing = true
    control.isDeleteFailing = true
    control.isReadFailing = true
    expect(await tabA.save(alice, record("mine"))).toBe(SAVE_RESULTS.memoryOnly)

    await tabB.save(alice, record("fresh"))
    control.isSaveFailing = false
    control.isDeleteFailing = false
    control.isReadFailing = false
    await tabA.purgeExpired()

    expect(inner.entries.get(draftKey(alice))?.record.text).toBe("fresh")
  })

  test("a draft another tab saves before the revision would be read survives the retry", async () => {
    const { inner, control, backend } = controlled()
    const tabA = createComposerDraftStorage({ backend, now: () => 1 })
    const tabB = await readyTab(inner, () => 2)
    await tabA.load({ ...alice, conversationId: "probe" })
    await tabA.save(alice, record("old"))
    control.isDeleteFailing = true
    control.onDelete = async () => {
      control.onDelete = undefined
      await tabB.save(alice, record("fresh"))
    }
    await tabA.remove(alice)

    control.isDeleteFailing = false
    await tabA.purgeExpired()

    expect(inner.entries.get(draftKey(alice))?.record.text).toBe("fresh")
    expect(tabA.hasMemoryOnlyWork()).toBe(false)
  })

  test("the retry deletes with the revision this tab saved, even when the disk cannot be read", async () => {
    const { inner, control, backend } = controlled()
    const tabA = createComposerDraftStorage({ backend, now: () => 7 })
    await tabA.load({ ...alice, conversationId: "probe" })
    await tabA.save(alice, record("old"))
    control.isDeleteFailing = true
    control.isReadFailing = true
    await tabA.remove(alice)
    expect(tabA.hasMemoryOnlyWork()).toBe(true)

    control.isDeleteFailing = false
    control.isReadFailing = false
    control.deleteGuards.length = 0
    const savedRevision = inner.entries.get(draftKey(alice))?.revision
    await tabA.purgeExpired()

    expect(savedRevision).toBeTruthy()
    expect(control.deleteGuards).toEqual([savedRevision])
    expect(inner.entries.size).toBe(0)
    expect(tabA.hasMemoryOnlyWork()).toBe(false)
  })

  test("a new save of the key replaces the stale copy and clears the tombstone", async () => {
    const { inner, control, storage } = await withFailingDelete()
    await storage.save(alice, record())
    control.isFailing = true
    await storage.remove(alice)
    control.isFailing = false

    expect(await storage.save(alice, record("new"))).toBe(SAVE_RESULTS.stored)
    expect(storage.hasMemoryOnlyWork()).toBe(false)
    expect((await storage.load(alice))?.text).toBe("new")
    expect(inner.entries.size).toBe(1)
  })
})

describe("two tabs that save in the same millisecond", () => {
  const record = (text: string) => recordFromDraft(draftWith([], text))

  test("a guarded delete leaves the other tab's draft saved in the same millisecond", async () => {
    const inner = createMemoryBackend()
    const tabA = await readyTab(inner, () => 1)
    const tabB = await readyTab(inner, () => 1)
    await tabA.save(alice, record("mine"))
    await tabB.save(alice, record("theirs"))

    await tabA.remove(alice)

    expect(inner.entries.get(draftKey(alice))?.record.text).toBe("theirs")
  })

  test("a tombstone retry leaves the draft another tab saved in the same millisecond", async () => {
    const inner = createMemoryBackend()
    const control = { isFailing: false }
    const backend: DraftBackend = {
      ...inner,
      deleteDraft: (key, guard) =>
        control.isFailing
          ? Promise.reject(new Error("delete failed"))
          : inner.deleteDraft(key, guard),
    }
    const tabA = createComposerDraftStorage({ backend, now: () => 1 })
    const tabB = await readyTab(inner, () => 1)
    await tabA.load({ ...alice, conversationId: "probe" })
    await tabA.save(alice, record("mine"))
    control.isFailing = true
    await tabA.remove(alice)

    await tabB.save(alice, record("theirs"))
    control.isFailing = false
    await tabA.purgeExpired()

    expect(inner.entries.get(draftKey(alice))?.record.text).toBe("theirs")
  })

  test("a sweep leaves the draft another tab saved in the same millisecond", async () => {
    const inner = createMemoryBackend()
    const tabB = await readyTab(inner, () => 1)
    const sweeper = createComposerDraftStorage({
      backend: {
        ...inner,
        deleteDraft: async (key, guard) => {
          await tabB.save(alice, record("theirs"))
          return inner.deleteDraft(key, guard)
        },
      },
      now: () => 1,
    })
    await sweeper.load({ ...alice, conversationId: "probe" })
    await tabB.save(alice, record("old"))

    await sweeper.discardOtherUsers("u9")

    expect(inner.entries.get(draftKey(alice))?.record.text).toBe("theirs")
  })

  test("an unchanged save keeps the stored revision, a written one replaces it", async () => {
    const inner = createMemoryBackend()
    const tab = await readyTab(inner, () => 1)
    await tab.save(alice, record("same"))
    const first = inner.entries.get(draftKey(alice))?.revision
    await tab.save(alice, record("same"))
    expect(first).toBeTruthy()
    expect(inner.entries.get(draftKey(alice))?.revision).toBe(first)

    await tab.save(alice, record("other"))
    expect(inner.entries.get(draftKey(alice))?.revision).not.toBe(first)
  })
})

describe("a delete needs a revision this tab saved or loaded", () => {
  const record = (text: string) =>
    recordFromDraft(setDraftText(createComposerDraft(), text))
  const textOnDisk = (backend: ReturnType<typeof createMemoryBackend>) =>
    backend.entries.get(draftKey(alice))?.record.text

  test("empty saves after another tab replaced the draft never delete it", async () => {
    const inner = createMemoryBackend()
    const tabA = await readyTab(inner, () => 1)
    const tabB = await readyTab(inner, () => 2)
    await tabA.save(alice, record("a"))
    await tabB.save(alice, record("b"))

    await tabA.save(alice, record(""))
    await tabA.save(alice, record(""))
    await tabA.remove(alice)

    expect(textOnDisk(inner)).toBe("b")
    // The newer copy is not suppressed for a later load.
    expect((await tabA.load(alice))?.text).toBe("b")
    expect(tabA.hasMemoryOnlyWork()).toBe(false)
  })

  test("a key this tab never saved or loaded is not deleted from the disk", async () => {
    const inner = createMemoryBackend()
    const tabA = await readyTab(inner, () => 1)
    const tabB = await readyTab(inner, () => 2)
    await tabB.save(alice, record("b"))

    await tabA.remove(alice)

    expect(textOnDisk(inner)).toBe("b")
  })
})
