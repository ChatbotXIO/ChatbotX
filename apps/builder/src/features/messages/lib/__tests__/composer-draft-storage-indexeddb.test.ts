// @vitest-environment node
import { IDBFactory } from "fake-indexeddb"
import { describe, expect, test, vi } from "vitest"
import { createComposerDraft, setDraftText } from "../composer-draft"
import {
  createComposerDraftStorage,
  createIndexedDbBackend,
  type DraftBackend,
  fileIdsOf,
  type PersistedEntry,
  recordFromDraft,
  SAVE_DRAFT_OUTCOMES,
  type SaveDraftOutcome,
} from "../composer-draft-storage"

const DATABASE_NAME = "chatbotx-composer-drafts"

const entryOf = (
  key: string,
  fileIds: string[],
  updatedAt = 1,
): PersistedEntry => ({
  key,
  revision: `r${updatedAt}`,
  userId: "u1",
  workspaceId: "w1",
  conversationId: key,
  updatedAt,
  bytes: 0,
  record: {
    text: "hello",
    attachments: fileIds.map((id) => ({
      kind: "local" as const,
      id,
      uploadId: null,
    })),
    batch: null,
    recovery: null,
  },
})

const fileOf = (name: string, content = name): File =>
  new File([content], name, { type: "text/plain" })

const filesOf = (...names: string[]): Map<string, File> =>
  new Map(names.map((name) => [name, fileOf(name)]))

const factories = new WeakMap<DraftBackend, IDBFactory>()

const openBackend = (factory: IDBFactory): DraftBackend => {
  const backend = createIndexedDbBackend(factory)
  if (!backend) {
    throw new Error("no backend")
  }
  factories.set(backend, factory)
  return backend
}

const NO_CAP = Number.MAX_SAFE_INTEGER

const saveDraftResult = (
  backend: DraftBackend,
  entry: PersistedEntry,
  files: Map<string, File>,
  capBytes = NO_CAP,
  epoch = 0,
) => backend.saveDraft(entry, files, capBytes, epoch)

const saveDraft = async (
  ...args: Parameters<typeof saveDraftResult>
): Promise<SaveDraftOutcome> => (await saveDraftResult(...args)).outcome

const getEntry = async (backend: DraftBackend, key: string) =>
  (await backend.getDraft(key))?.entry

/** Reads a File straight from the database, apart from the backend under test. */
const getFile = async (
  backend: DraftBackend,
  id: string,
): Promise<File | undefined> => {
  const factory = factories.get(backend)
  if (!factory) {
    throw new Error("unknown backend")
  }
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(DATABASE_NAME)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise<File | undefined>((resolve, reject) => {
      const request = database
        .transaction("files", "readonly")
        .objectStore("files")
        .get(id)
      request.onsuccess = () => resolve(request.result as File | undefined)
      request.onerror = () => reject(request.error)
    })
  } finally {
    database.close()
  }
}

const storedFileIds = async (
  backend: DraftBackend,
  ids: string[],
): Promise<string[]> => {
  const found = await Promise.all(ids.map((id) => getFile(backend, id)))
  return ids.filter((_, index) => found[index] !== undefined)
}

/** No entry names a File that is not stored. */
const expectNoDanglingFiles = async (
  backend: DraftBackend,
  allIds: string[],
): Promise<void> => {
  const stored = new Set(await storedFileIds(backend, allIds))
  for (const entry of await backend.getAllEntries()) {
    for (const id of fileIdsOf(entry.record)) {
      expect(stored.has(id), `${entry.key} names missing file ${id}`).toBe(true)
    }
  }
}

const databaseStores = (
  factory: IDBFactory,
): Promise<{ version: number; stores: string[] }> =>
  new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME)
    request.onsuccess = () => {
      const database = request.result
      const result = {
        version: database.version,
        stores: Array.from(database.objectStoreNames).sort(),
      }
      database.close()
      resolve(result)
    }
    request.onerror = () => reject(request.error)
  })

/**
 * A factory whose connections report "open" only once `gate` resolves: the
 * tab's save has started, its IndexedDB connection is still opening.
 */
const gatedFactory = (base: IDBFactory, gate: Promise<void>): IDBFactory => {
  const gated: IDBFactory = Object.create(base)
  gated.open = (name: string, version?: number): IDBOpenDBRequest => {
    const request = base.open(name, version)
    let handler: IDBOpenDBRequest["onsuccess"] = null
    Object.defineProperty(request, "onsuccess", {
      configurable: true,
      get: () => (event: Event) => {
        gate.then(() => handler?.call(request, event))
      },
      set: (next: IDBOpenDBRequest["onsuccess"]) => {
        handler = next
      },
    })
    return request
  }
  return gated
}

describe("a clear in another tab fences a save that was asked before it", () => {
  const setup = () => {
    const base = new IDBFactory()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    // Same database, two connections: tab A's open is held back.
    const tabA = openBackend(gatedFactory(base, gate))
    const tabB = openBackend(base)
    return { tabA, tabB, release }
  }

  test("the backend refuses the stale write and stores nothing", async () => {
    const { tabA, tabB, release } = setup()
    const pending = saveDraft(
      tabA,
      entryOf("k1", ["a"]),
      filesOf("a"),
      NO_CAP,
      0,
    )
    await tabB.clear()
    release()

    expect(await pending).toBe(SAVE_DRAFT_OUTCOMES.stale)
    expect(await tabB.getAllEntries()).toEqual([])
    expect(await storedFileIds(tabB, ["a"])).toEqual([])
  })

  test("a save asked after the clear is stored", async () => {
    const { tabA, tabB } = setup()
    await tabB.clear()
    expect(await saveDraft(tabB, entryOf("k1", []), filesOf(), NO_CAP, 1)).toBe(
      SAVE_DRAFT_OUTCOMES.written,
    )
    expect(tabA).toBeDefined()
  })

  test("a save asked after the clear but before the broadcast is refused, whatever the clocks say", async () => {
    // Two tabs, no gate: A never learns of B's clear. No clock is consulted,
    // so the same instant (or a clock moved back) changes nothing.
    const base = new IDBFactory()
    const tabA = openBackend(base)
    const tabB = openBackend(base)
    const identity = { userId: "u1", workspaceId: "w1", conversationId: "c1" }
    const storage = createComposerDraftStorage({ backend: tabA, now: () => 5 })
    await storage.load(identity)
    await tabB.clear()

    expect(
      await storage.save(
        identity,
        recordFromDraft(setDraftText(createComposerDraft(), "old again")),
      ),
    ).toBe("discarded")
    expect(await tabB.getAllEntries()).toEqual([])

    // The refusal told this tab of the clear it missed: it is invalidated and
    // writes nothing more (the page reloads).
    expect(
      await storage.save(
        identity,
        recordFromDraft(setDraftText(createComposerDraft(), "new account")),
      ),
    ).toBe("discarded")
    expect(await tabB.getAllEntries()).toEqual([])
  })

  test("tab A's delayed completion does not delete tab B's fresh draft of the same key", async () => {
    const base = new IDBFactory()
    const tabA = openBackend(base)
    const tabB = openBackend(base)
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const delayedA: DraftBackend = {
      ...tabA,
      saveDraft: async (entry, files, capBytes, epoch) => {
        await gate
        return tabA.saveDraft(entry, files, capBytes, epoch)
      },
    }
    const identity = { userId: "u1", workspaceId: "w1", conversationId: "c1" }
    const storageA = createComposerDraftStorage({
      backend: delayedA,
      now: () => 100,
    })
    await storageA.load(identity)
    const pending = storageA.save(
      identity,
      recordFromDraft(setDraftText(createComposerDraft(), "old account")),
    )
    // B clears, then saves the new account's draft under the same key.
    const epoch = await tabB.clear()
    await saveDraft(tabB, entryOf("u1:w1:c1", [], 7), filesOf(), NO_CAP, epoch)
    release()

    expect(await pending).toBe("discarded")
    expect((await getEntry(tabB, "u1:w1:c1"))?.updatedAt).toBe(7)
  })

  describe("one invalidation rule: a clear this tab has not seen invalidates its epoch", () => {
    const identity = { userId: "u1", workspaceId: "w1", conversationId: "c1" }
    const draftKeyOfIdentity = "u1:w1:c1"
    const textRecord = (text: string) =>
      recordFromDraft(setDraftText(createComposerDraft(), text))
    const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
    const twoTabs = () => {
      const base = new IDBFactory()
      const tabA = openBackend(base)
      const tabB = openBackend(base)
      return {
        tabA,
        tabB,
        storageA: createComposerDraftStorage({ backend: tabA, now: () => 5 }),
        storageB: createComposerDraftStorage({ backend: tabB, now: () => 5 }),
      }
    }

    test("an epoch read that was waiting when the clear arrived neither writes nor caches the new epoch", async () => {
      const base = new IDBFactory()
      const inner = openBackend(base)
      const tabB = openBackend(base)
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      // This tab's epoch is unknown (its restore failed) and the read is slow.
      const storageA = createComposerDraftStorage({
        backend: {
          ...inner,
          getEpoch: async () => {
            await gate
            return inner.getEpoch()
          },
        },
        now: () => 5,
      })
      const storageB = createComposerDraftStorage({
        backend: tabB,
        now: () => 5,
      })
      const pending = storageA.save(identity, textRecord("old account"))
      await pause()
      await storageB.clearAll()
      storageA.invalidate()
      release()

      expect(await pending).toBe("discarded")
      expect(await tabB.getAllEntries()).toEqual([])
      // The tab knows a clear happened: it writes nothing more, ever.
      expect(await storageA.save(identity, textRecord("new account"))).toBe(
        "discarded",
      )
      expect(await tabB.getAllEntries()).toEqual([])
    })

    test("a save refused for a clear it missed invalidates the tab: it is told once and writes nothing more", async () => {
      const { tabB, storageA, storageB } = twoTabs()
      const invalidated = vi.fn()
      storageA.onInvalidated(invalidated)
      await storageA.load(identity)
      await storageB.clearAll() // no broadcast reaches A

      expect(await storageA.save(identity, textRecord("old"))).toBe("discarded")
      expect(invalidated).toHaveBeenCalledTimes(1)
      expect(await tabB.getAllEntries()).toEqual([])

      expect(await storageA.save(identity, textRecord("new"))).toBe("discarded")
      expect(invalidated).toHaveBeenCalledTimes(1)
      expect(await tabB.getAllEntries()).toEqual([])
    })

    test("a delete refused for a clear it missed invalidates the tab the same way", async () => {
      const { storageA, storageB } = twoTabs()
      const invalidated = vi.fn()
      storageA.onInvalidated(invalidated)
      await storageA.load(identity)
      await storageB.clearAll()

      await storageA.remove(identity)

      expect(invalidated).toHaveBeenCalledTimes(1)
    })

    test("an empty save with an old epoch does not delete another tab's fresh draft", async () => {
      const { tabB, storageA, storageB } = twoTabs()
      await storageA.load(identity)
      await storageB.clearAll()
      await storageB.save(identity, textRecord("fresh"))

      expect(await storageA.save(identity, textRecord(""))).toBe("discarded")
      expect((await getEntry(tabB, draftKeyOfIdentity))?.record.text).toBe(
        "fresh",
      )
    })

    test("the memory fallback's cleanup with an old epoch does not delete another tab's fresh draft", async () => {
      const base = new IDBFactory()
      const inner = openBackend(base)
      const tabB = openBackend(base)
      const storageA = createComposerDraftStorage({
        backend: {
          ...inner,
          saveDraft: () => Promise.reject(new Error("quota")),
        },
        now: () => 5,
      })
      const storageB = createComposerDraftStorage({
        backend: tabB,
        now: () => 5,
      })
      await storageA.load(identity)
      await storageB.clearAll()
      await storageB.save(identity, textRecord("fresh"))

      expect(await storageA.save(identity, textRecord("old"))).toBe("discarded")
      expect(storageA.hasMemoryOnlyWork()).toBe(false)
      expect((await getEntry(tabB, draftKeyOfIdentity))?.record.text).toBe(
        "fresh",
      )
    })

    test("an explicit remove with an old epoch does not delete another tab's fresh draft", async () => {
      const { tabB, storageA, storageB } = twoTabs()
      await storageA.load(identity)
      await storageB.clearAll()
      await storageB.save(identity, textRecord("fresh"))

      await storageA.remove(identity)
      expect((await getEntry(tabB, draftKeyOfIdentity))?.record.text).toBe(
        "fresh",
      )
    })
  })

  test("clear raises the epoch by one, and an unused database is at 0", async () => {
    const backend = openBackend(new IDBFactory())
    expect(await backend.getEpoch()).toBe(0)
    expect(await backend.clear()).toBe(1)
    expect(await backend.clear()).toBe(2)
    expect(await backend.getEpoch()).toBe(2)
  })

  test("the epoch survives the sweep and a legacy cleared-at marker is swept", async () => {
    const factory = new IDBFactory()
    const backend = openBackend(factory)
    await backend.clear()
    await new Promise<void>((resolve, reject) => {
      const request = factory.open(DATABASE_NAME)
      request.onsuccess = () => {
        const database = request.result
        const transaction = database.transaction("files", "readwrite")
        transaction.objectStore("files").put(5, "__clearedAt__")
        transaction.oncomplete = () => {
          database.close()
          resolve()
        }
        transaction.onerror = () => reject(transaction.error)
      }
    })
    await backend.sweepOrphanFiles()
    expect(await backend.getEpoch()).toBe(1)
    expect(await storedFileIds(backend, ["__clearedAt__"])).toEqual([])
  })
})

describe("a tombstone across two tabs on one database", () => {
  test("the retry of a refused delete leaves the draft another tab saved since", async () => {
    const factory = new IDBFactory()
    const real = openBackend(factory)
    const control = { isFailing: false }
    const flaky: DraftBackend = {
      ...real,
      deleteDraft: (key, guard) =>
        control.isFailing
          ? Promise.reject(new Error("delete failed"))
          : real.deleteDraft(key, guard),
    }
    const identity = { userId: "u1", workspaceId: "w1", conversationId: "c1" }
    const record = (text: string) =>
      recordFromDraft(setDraftText(createComposerDraft(), text))
    const tabA = createComposerDraftStorage({ backend: flaky, now: () => 1 })
    const tabB = createComposerDraftStorage({
      backend: openBackend(factory),
      now: () => 2,
    })
    // Both tabs know the epoch before any content: saves reach the disk.
    const probe = { ...identity, conversationId: "probe" }
    await tabA.load(probe)
    await tabB.load(probe)
    await tabA.save(identity, record("old"))
    control.isFailing = true
    await tabA.remove(identity)

    await tabB.save(identity, record("fresh"))
    control.isFailing = false
    await tabA.purgeExpired()

    const stored = await real.getAllEntries()
    expect(stored.map((entry) => entry.record.text)).toEqual(["fresh"])
  })
})

describe("a tombstone whose revision is fixed before the delete", () => {
  const identity = { userId: "u1", workspaceId: "w1", conversationId: "c1" }
  const record = (text: string) =>
    recordFromDraft(setDraftText(createComposerDraft(), text))
  const probe = { ...identity, conversationId: "probe" }

  const flakyTab = async (factory: IDBFactory, now: number) => {
    const real = openBackend(factory)
    const control = {
      isDeleteFailing: false,
      isReadFailing: false,
      isSaveFailing: false,
      onDelete: undefined as (() => Promise<void>) | undefined,
    }
    const backend: DraftBackend = {
      ...real,
      saveDraft: (...args) =>
        control.isSaveFailing
          ? Promise.reject(new Error("save failed"))
          : real.saveDraft(...args),
      getDraft: (key) =>
        control.isReadFailing
          ? Promise.reject(new Error("read failed"))
          : real.getDraft(key),
      deleteDraft: async (key, guard) => {
        await control.onDelete?.()
        if (control.isDeleteFailing) {
          throw new Error("delete failed")
        }
        return real.deleteDraft(key, guard)
      },
    }
    const storage = createComposerDraftStorage({ backend, now: () => now })
    await storage.load(probe)
    return { real, control, storage }
  }

  test("a tab that never knew the disk copy leaves another tab's draft when the disk answers again", async () => {
    const factory = new IDBFactory()
    const a = await flakyTab(factory, 1)
    const b = await flakyTab(factory, 2)
    a.control.isSaveFailing = true
    a.control.isDeleteFailing = true
    a.control.isReadFailing = true
    await a.storage.save(identity, record("mine"))

    await b.storage.save(identity, record("fresh"))
    a.control.isSaveFailing = false
    a.control.isDeleteFailing = false
    a.control.isReadFailing = false
    await a.storage.purgeExpired()

    const stored = await a.real.getAllEntries()
    expect(stored.map((entry) => entry.record.text)).toEqual(["fresh"])
  })

  test("a draft another tab saves during the failed delete survives the retry", async () => {
    const factory = new IDBFactory()
    const a = await flakyTab(factory, 1)
    const b = await flakyTab(factory, 2)
    await a.storage.save(identity, record("old"))
    a.control.isDeleteFailing = true
    a.control.onDelete = async () => {
      a.control.onDelete = undefined
      await b.storage.save(identity, record("fresh"))
    }
    await a.storage.remove(identity)

    a.control.isDeleteFailing = false
    await a.storage.purgeExpired()

    const stored = await a.real.getAllEntries()
    expect(stored.map((entry) => entry.record.text)).toEqual(["fresh"])
  })

  test("a known revision is deleted by the retry when nothing newer was saved and reads fail", async () => {
    const factory = new IDBFactory()
    const a = await flakyTab(factory, 1)
    await a.storage.save(identity, record("old"))
    a.control.isDeleteFailing = true
    a.control.isReadFailing = true
    await a.storage.remove(identity)
    expect(a.storage.hasMemoryOnlyWork()).toBe(true)

    a.control.isDeleteFailing = false
    a.control.isReadFailing = false
    await a.storage.purgeExpired()

    expect(await a.real.getAllEntries()).toEqual([])
    expect(a.storage.hasMemoryOnlyWork()).toBe(false)
  })
})

describe("IndexedDB draft backend", () => {
  test("returns null without a factory", () => {
    expect(createIndexedDbBackend(undefined)).toBeNull()
  })

  test("round-trips an entry and its Files", async () => {
    const backend = openBackend(new IDBFactory())
    const entry = entryOf("k1", ["a"])
    await saveDraft(
      backend,
      entry,
      new Map([["a", fileOf("a.txt", "payload")]]),
    )

    expect(await getEntry(backend, "k1")).toEqual(entry)
    expect(await backend.getAllEntries()).toEqual([entry])
    const file = await getFile(backend, "a")
    expect(file?.name).toBe("a.txt")
    expect(file?.type).toBe("text/plain")
    expect(file?.size).toBe(7)
    expect(await file?.text()).toBe("payload")
  })

  test("writes only the Files not stored yet", async () => {
    const backend = openBackend(new IDBFactory())
    await saveDraft(
      backend,
      entryOf("k1", ["a"]),
      new Map([["a", fileOf("a.txt", "original")]]),
    )
    await saveDraft(
      backend,
      entryOf("k1", ["a", "b"], 2),
      new Map([
        ["a", fileOf("a.txt", "replacement")],
        ["b", fileOf("b.txt", "new")],
      ]),
    )

    expect(await (await getFile(backend, "a"))?.text()).toBe("original")
    expect(await (await getFile(backend, "b"))?.text()).toBe("new")
  })

  test("deletes the Files a saved entry no longer names", async () => {
    const backend = openBackend(new IDBFactory())
    await saveDraft(backend, entryOf("k1", ["a", "b"]), filesOf("a", "b"))
    await saveDraft(backend, entryOf("k1", ["b"], 2), filesOf("b"))

    expect(await storedFileIds(backend, ["a", "b"])).toEqual(["b"])
  })

  test("deleteDraft removes the entry and its Files", async () => {
    const backend = openBackend(new IDBFactory())
    await saveDraft(backend, entryOf("k1", ["a"]), filesOf("a"))
    await saveDraft(backend, entryOf("k2", ["b"]), filesOf("b"))
    await backend.deleteDraft("k1")

    expect(await getEntry(backend, "k1")).toBeUndefined()
    expect(await storedFileIds(backend, ["a", "b"])).toEqual(["b"])
  })

  test("a stale expectedRevision keeps the fresh entry and its Files", async () => {
    const backend = openBackend(new IDBFactory())
    await saveDraft(backend, entryOf("k1", ["a"], 1), filesOf("a"))
    await saveDraft(backend, entryOf("k1", ["a", "b"], 2), filesOf("a", "b"))

    await backend.deleteDraft("k1", { expectedRevision: "r1" })
    expect((await getEntry(backend, "k1"))?.updatedAt).toBe(2)
    expect(await storedFileIds(backend, ["a", "b"])).toEqual(["a", "b"])

    await backend.deleteDraft("k1", { expectedRevision: "r2" })
    expect(await getEntry(backend, "k1")).toBeUndefined()
    expect(await storedFileIds(backend, ["a", "b"])).toEqual([])
  })

  test("deleteDraft with an epoch that is not the stored one deletes nothing and says so", async () => {
    const backend = openBackend(new IDBFactory())
    await backend.clear()
    await saveDraft(backend, entryOf("k1", ["a"]), filesOf("a"), NO_CAP, 1)

    expect(await backend.deleteDraft("k1", { epoch: 0 })).toBe(true)
    expect(await getEntry(backend, "k1")).toBeDefined()
    expect(await backend.deleteDraft("k1", { epoch: 1 })).toBe(false)
    expect(await getEntry(backend, "k1")).toBeUndefined()
  })

  test("sweepOrphanFiles removes a File written without any entry", async () => {
    const factory = new IDBFactory()
    const backend = openBackend(factory)
    await saveDraft(backend, entryOf("k1", ["a"]), filesOf("a"))
    // Plant a File no entry names, as an interrupted older write would.
    await new Promise<void>((resolve, reject) => {
      const request = factory.open(DATABASE_NAME)
      request.onsuccess = () => {
        const database = request.result
        const transaction = database.transaction("files", "readwrite")
        transaction.objectStore("files").put(fileOf("orphan"), "orphan")
        transaction.oncomplete = () => {
          database.close()
          resolve()
        }
        transaction.onerror = () => reject(transaction.error)
      }
    })
    expect(await storedFileIds(backend, ["orphan"])).toEqual(["orphan"])

    await backend.sweepOrphanFiles()

    expect(await storedFileIds(backend, ["a", "orphan"])).toEqual(["a"])
  })

  test("a File that cannot be stored rolls back the whole save", async () => {
    const backend = openBackend(new IDBFactory())
    await saveDraft(backend, entryOf("k1", ["a"], 1), filesOf("a"))
    // The second File cannot be cloned, so its put throws inside the transaction.
    const files = new Map<string, File>([
      ["b", fileOf("b")],
      ["c", (() => undefined) as unknown as File],
    ])

    await expect(
      saveDraft(backend, entryOf("k1", ["b", "c"], 2), files),
    ).rejects.toThrow()

    expect((await getEntry(backend, "k1"))?.updatedAt).toBe(1)
    expect(await storedFileIds(backend, ["a", "b", "c"])).toEqual(["a"])
  })

  test("an entry that cannot be stored rolls back the Files written before it", async () => {
    const backend = openBackend(new IDBFactory())
    await saveDraft(backend, entryOf("k1", ["a"], 1), filesOf("a"))
    const good = entryOf("k1", ["b"], 2)
    const unclonable = {
      ...good,
      record: { ...good.record, text: (() => undefined) as unknown as string },
    }

    await expect(saveDraft(backend, unclonable, filesOf("b"))).rejects.toThrow()

    expect((await getEntry(backend, "k1"))?.updatedAt).toBe(1)
    expect(await storedFileIds(backend, ["a", "b"])).toEqual(["a"])
  })

  test("two tabs interleaving never leave an entry naming a missing File", async () => {
    const factory = new IDBFactory()
    const tabA = openBackend(factory)
    const tabB = openBackend(factory)
    const ids = ["a", "b", "c", "d"]
    await saveDraft(tabA, entryOf("k1", ["a"], 1), filesOf("a"))

    await Promise.all([
      saveDraft(tabA, entryOf("k1", ["a", "b"], 2), filesOf("a", "b")),
      tabB.sweepOrphanFiles(),
      tabB.deleteDraft("k1", { expectedRevision: "r1" }),
      tabA.sweepOrphanFiles(),
      saveDraft(tabB, entryOf("k2", ["c"], 2), filesOf("c")),
      tabA.deleteDraft("k2", { expectedRevision: "r1" }),
      saveDraft(tabB, entryOf("k1", ["b", "d"], 3), filesOf("b", "d")),
      tabA.sweepOrphanFiles(),
    ])
    await expectNoDanglingFiles(tabA, ids)
    await expectNoDanglingFiles(tabB, ids)

    await Promise.all([
      tabA.deleteDraft("k1"),
      saveDraft(tabB, entryOf("k1", ["a", "c"], 4), filesOf("a", "c")),
      tabA.sweepOrphanFiles(),
    ])
    await expectNoDanglingFiles(tabA, ids)
    // After a sweep, no File is left that no entry names.
    await tabA.sweepOrphanFiles()
    const named = new Set(
      (await tabA.getAllEntries()).flatMap((entry) => [
        ...fileIdsOf(entry.record),
      ]),
    )
    expect(new Set(await storedFileIds(tabA, ids))).toEqual(named)
  })

  test("clear empties both stores", async () => {
    const backend = openBackend(new IDBFactory())
    await saveDraft(backend, entryOf("k1", ["a"]), filesOf("a"))
    await saveDraft(backend, entryOf("k2", ["b"]), filesOf("b"))

    await backend.clear()

    expect(await backend.getAllEntries()).toEqual([])
    expect(await storedFileIds(backend, ["a", "b"])).toEqual([])
  })

  test("getDraft returns the entry with its Files", async () => {
    const backend = openBackend(new IDBFactory())
    await saveDraft(backend, entryOf("k1", ["a", "b"]), filesOf("a", "b"))

    const read = await backend.getDraft("k1")

    expect(read?.entry.key).toBe("k1")
    expect([...(read?.files.keys() ?? [])].sort()).toEqual(["a", "b"])
    expect(await backend.getDraft("missing")).toBeUndefined()
  })

  test("an identical record writes nothing but a missing File is written back", async () => {
    const backend = openBackend(new IDBFactory())
    const entry = entryOf("k1", ["a"], 1)
    expect(await saveDraft(backend, entry, filesOf("a"))).toBe(
      SAVE_DRAFT_OUTCOMES.written,
    )
    expect(
      await saveDraft(backend, { ...entry, updatedAt: 9 }, filesOf("a")),
    ).toBe(SAVE_DRAFT_OUTCOMES.unchanged)
    expect((await getEntry(backend, "k1"))?.updatedAt).toBe(1)
    // The result names the revision the store holds, not the one asked for.
    expect(
      (
        await saveDraftResult(
          backend,
          { ...entry, updatedAt: 9, revision: "other" },
          filesOf("a"),
        )
      ).revision,
    ).toBe("r1")

    await backend.deleteDraft("k1")
    expect(await saveDraft(backend, entry, filesOf("a"))).toBe(
      SAVE_DRAFT_OUTCOMES.written,
    )
    expect(await storedFileIds(backend, ["a"])).toEqual(["a"])
  })

  test("an unchanged save keeps the stored revision, so the next clear really deletes", async () => {
    const backend = openBackend(new IDBFactory())
    const identity = { userId: "u1", workspaceId: "w1", conversationId: "c1" }
    const state = { now: 1000 }
    const storage = createComposerDraftStorage({
      backend,
      now: () => state.now,
    })
    await storage.load({ ...identity, conversationId: "probe" })
    const record = recordFromDraft(setDraftText(createComposerDraft(), "hi"))
    await storage.save(identity, record)
    state.now += 1000
    expect(await storage.save(identity, record)).toBe("stored")
    state.now += 1000
    await storage.save(
      identity,
      recordFromDraft(setDraftText(createComposerDraft(), "")),
    )
    expect(await backend.getAllEntries()).toEqual([])
    expect(await storage.load(identity)).toBeNull()
  })

  test("two tabs saving at once cannot both fit under the cap", async () => {
    const factory = new IDBFactory()
    const tabA = openBackend(factory)
    const tabB = openBackend(factory)
    const sized = (key: string, id: string): PersistedEntry => ({
      ...entryOf(key, [id]),
      bytes: 20,
    })

    const outcomes = await Promise.all([
      saveDraft(tabA, sized("k1", "a"), filesOf("a"), 30),
      saveDraft(tabB, sized("k2", "b"), filesOf("b"), 30),
    ])

    expect([...outcomes].sort()).toEqual(
      [SAVE_DRAFT_OUTCOMES.overCap, SAVE_DRAFT_OUTCOMES.written].sort(),
    )
    expect(await tabA.getAllEntries()).toHaveLength(1)
  })

  describe("upgrade", () => {
    test("a fresh database gets both stores", async () => {
      const factory = new IDBFactory()
      await openBackend(factory).getAllEntries()

      expect(await databaseStores(factory)).toEqual({
        version: 3,
        stores: ["drafts", "files"],
      })
    })

    test("version 2 entries have no revision token and are dropped", async () => {
      const factory = new IDBFactory()
      await new Promise<void>((resolve, reject) => {
        const request = factory.open(DATABASE_NAME, 2)
        request.onupgradeneeded = () => {
          request.result
            .createObjectStore("drafts", { keyPath: "key" })
            .put({ key: "old", updatedAt: 1 })
          request.result.createObjectStore("files")
        }
        request.onsuccess = () => {
          request.result.close()
          resolve()
        }
        request.onerror = () => reject(request.error)
      })

      expect(await openBackend(factory).getAllEntries()).toEqual([])
    })

    test("version 1 gets the files store and loses its entries", async () => {
      const factory = new IDBFactory()
      await new Promise<void>((resolve, reject) => {
        const request = factory.open(DATABASE_NAME, 1)
        request.onupgradeneeded = () => {
          request.result
            .createObjectStore("drafts", { keyPath: "key" })
            .put({ key: "old", record: { text: "old", attachments: [] } })
        }
        request.onsuccess = () => {
          request.result.close()
          resolve()
        }
        request.onerror = () => reject(request.error)
      })

      const backend = openBackend(factory)
      expect(await backend.getAllEntries()).toEqual([])
      expect(await databaseStores(factory)).toEqual({
        version: 3,
        stores: ["drafts", "files"],
      })
      await saveDraft(backend, entryOf("k1", ["a"]), filesOf("a"))
      expect(await storedFileIds(backend, ["a"])).toEqual(["a"])
    })
  })
})

describe("a delete needs a revision this tab saved or loaded (IndexedDB)", () => {
  const identity = { userId: "u1", workspaceId: "w1", conversationId: "c1" }
  const record = (text: string) =>
    recordFromDraft(setDraftText(createComposerDraft(), text))
  const probe = { ...identity, conversationId: "probe" }
  const readyTab = async (factory: IDBFactory, now: number) => {
    const backend = openBackend(factory)
    const storage = createComposerDraftStorage({ backend, now: () => now })
    await storage.load(probe)
    return { backend, storage }
  }

  test("empty saves after another tab replaced the draft never delete it", async () => {
    const factory = new IDBFactory()
    const a = await readyTab(factory, 1)
    const b = await readyTab(factory, 2)
    await a.storage.save(identity, record("a"))
    await b.storage.save(identity, record("b"))

    await a.storage.save(identity, record(""))
    await a.storage.save(identity, record(""))

    const stored = await a.backend.getAllEntries()
    expect(stored.map((entry) => entry.record.text)).toEqual(["b"])
  })

  test("a key this tab never saved or loaded is not deleted", async () => {
    const factory = new IDBFactory()
    const a = await readyTab(factory, 1)
    const b = await readyTab(factory, 2)
    await b.storage.save(identity, record("b"))

    await a.storage.remove(identity)

    const stored = await a.backend.getAllEntries()
    expect(stored.map((entry) => entry.record.text)).toEqual(["b"])
  })

  test("a single tab's save then empty save deletes the draft", async () => {
    const factory = new IDBFactory()
    const a = await readyTab(factory, 1)
    await a.storage.save(identity, record("a"))
    await a.storage.save(identity, record(""))

    expect(await a.backend.getAllEntries()).toEqual([])
  })
})
