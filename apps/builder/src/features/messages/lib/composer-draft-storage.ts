import {
  COMPOSER_PHASES,
  type ComposerBatch,
  type ComposerBatchPart,
  type ComposerBatchTarget,
  type ComposerDraft,
  type ComposerReplyDestination,
  createComposerDraft,
  createLocalAttachment,
  type DraftAttachment,
  hasContent,
  type LibraryAttachment,
  LOCAL_ATTACHMENT_STATUSES,
} from "./composer-draft"
import { releaseBatch } from "./composer-draft-send"

/**
 * Keeps each conversation's unsent composer in the browser (plain IndexedDB,
 * no dependency), so a reload brings back the text and files.
 *
 * - One record per user + workspace + conversation; operations apply in the order they
 *   were called (one at a time), so the last call wins even when an earlier
 *   one is slower.
 * - Each File is stored once, in its own object store keyed by attachment id;
 *   the draft record holds only ids. A save whose record is the one already
 *   stored (a progress tick, the same text) writes nothing, a changed one
 *   writes only the files not stored yet, and a file no record refers to any
 *   more is deleted. "Already stored" is judged inside the write transaction,
 *   against what is on disk now, never from this tab's memory: another tab may
 *   have replaced or deleted the draft since this tab last wrote it.
 * - While editing, only text, files and File Manager references are
 *   kept, never an upload id or a progress state.
 * - A message with files is kept until the server confirms it: from the
 *   handoff the record holds the batch with its upload ids, and each part is
 *   removed once confirmed. After a reload the parts not confirmed come back as
 *   a message that may already have been sent (`recovery`).
 * - Expires after 7 days; at most 200 MB of files in total, checked in the
 *   same transaction as the write. Over the cap, or on any storage error (no IndexedDB, private mode, quota), the draft stays in
 *   memory and `hasMemoryOnlyWork` tells the page to ask before closing.
 */

export const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const DRAFT_STORAGE_CAP_BYTES = 200 * 1024 * 1024

const DATABASE_NAME = "chatbotx-composer-drafts"
const DATABASE_VERSION = 3
const STORE_NAME = "drafts"
const FILE_STORE_NAME = "files"

export type DraftIdentity = {
  userId: string
  workspaceId: string
  conversationId: string
}

export const draftKey = ({
  userId,
  workspaceId,
  conversationId,
}: DraftIdentity): string => `${userId}:${workspaceId}:${conversationId}`

export type StoredLocalAttachment = {
  kind: "local"
  id: string
  file: File
  /** `null` while editing; set for a batch that was handed off. */
  uploadId: string | null
}

/** A local attachment as the database keeps it: the File is stored apart, by `id`. */
export type PersistedLocalAttachment = Omit<StoredLocalAttachment, "file">

export type StoredAttachment = LibraryAttachment | StoredLocalAttachment

export type PersistedAttachment = LibraryAttachment | PersistedLocalAttachment

export type StoredContent<A = StoredAttachment> = {
  text: string
  attachments: A[]
}

export type StoredRecovery<A = StoredAttachment> = StoredContent<A> & {
  target: ComposerBatchTarget
}

export type StoredBatch<A = StoredAttachment> = StoredContent<A> & {
  batchId: string
  target: ComposerBatchTarget
  parts: ComposerBatchPart[] | null
  confirmedParts: number
}

export type DraftRecord<A = StoredAttachment> = StoredContent<A> & {
  /** The message being uploaded or sent, apart from what is typed meanwhile. */
  batch: StoredBatch<A> | null
  /** A message that may already have been sent, waiting for the agent. */
  recovery: StoredRecovery<A> | null
  /** What the reply chip points at; absent in older drafts. */
  replyDestination?: ComposerReplyDestination
}

export type PersistedRecord = DraftRecord<PersistedAttachment>

export type StoredEntry<A = StoredAttachment> = DraftIdentity & {
  key: string
  /** When it was saved: expiry and ordering only, never a revision (two tabs can save in the same millisecond). */
  updatedAt: number
  /**
   * Unique per written save, kept by an `unchanged` one. Every conditional
   * delete compares it, so a delete aimed at one copy never takes another
   * tab's newer one.
   */
  revision: string
  /** Bytes of files in the record, for the cap. */
  bytes: number
  record: DraftRecord<A>
}

export type PersistedEntry = StoredEntry<PersistedAttachment>

/** An entry with its Files, as one read saw them. */
export type StoredDraft = { entry: PersistedEntry; files: Map<string, File> }

export const SAVE_DRAFT_OUTCOMES = {
  written: "written",
  unchanged: "unchanged",
  overCap: "overCap",
  /** The save's epoch is not the stored one: a clear happened since. */
  stale: "stale",
} as const
export type SaveDraftOutcome =
  (typeof SAVE_DRAFT_OUTCOMES)[keyof typeof SAVE_DRAFT_OUTCOMES]

/**
 * The decision of a save, from what the store holds right now. One rule for
 * every backend, so IndexedDB and the test stand-in cannot drift.
 */
export const decideDraftSave = (props: {
  entry: PersistedEntry
  previous: PersistedEntry | undefined
  /** Every stored entry (the previous one of this key included). */
  stored: readonly PersistedEntry[]
  /** Ids of the Files the store holds, among those the entry names. */
  heldFileIds: ReadonlySet<string>
  capBytes: number
}): SaveDraftOutcome => {
  const { entry, previous, stored, heldFileIds, capBytes } = props
  if (entry.bytes > 0) {
    const others = stored
      .filter((other) => other.key !== entry.key)
      .reduce((total, other) => total + other.bytes, 0)
    if (others + entry.bytes > capBytes) {
      return SAVE_DRAFT_OUTCOMES.overCap
    }
  }
  const isSameRecord =
    previous !== undefined &&
    JSON.stringify(previous.record) === JSON.stringify(entry.record)
  const hasEveryFile = [...fileIdsOf(entry.record)].every((id) =>
    heldFileIds.has(id),
  )
  return isSameRecord && hasEveryFile
    ? SAVE_DRAFT_OUTCOMES.unchanged
    : SAVE_DRAFT_OUTCOMES.written
}

/**
 * What a save did, and the revision the store holds for the key afterwards:
 * the entry's own `revision` when written, the PREVIOUS record's when
 * `unchanged` (the store keeps it), nothing when refused. A later guarded
 * delete must use this one, never the `revision` of the entry that was asked
 * to be saved.
 */
export type SaveDraftResult = {
  outcome: SaveDraftOutcome
  revision: string | undefined
}

export const draftSaveResult = (
  outcome: SaveDraftOutcome,
  entry: PersistedEntry,
  previous: PersistedEntry | undefined,
): SaveDraftResult => {
  if (outcome === SAVE_DRAFT_OUTCOMES.written) {
    return { outcome, revision: entry.revision }
  }
  return {
    outcome,
    revision:
      outcome === SAVE_DRAFT_OUTCOMES.unchanged
        ? previous?.revision
        : undefined,
  }
}

export type DeleteDraftGuard = { expectedRevision?: string; epoch?: number }

/**
 * The few operations the storage needs; IndexedDB or an in-memory stand-in.
 * Entries and Files live apart: an entry names its files by attachment id.
 *
 * Every change is atomic across both stores (one IndexedDB transaction), so
 * another tab can never see, or delete from under it, a half-written draft.
 */
export type DraftBackend = {
  /**
   * The entry and the Files it names, read in ONE transaction: another tab that
   * replaces the draft cannot delete a File between the two reads. A File that
   * is not stored is absent from `files`.
   */
  getDraft: (key: string) => Promise<StoredDraft | undefined>
  getAllEntries: () => Promise<PersistedEntry[]>
  /**
   * In one transaction: refuses with `overCap` when the other entries' bytes
   * plus this entry's exceed `capBytes`; does nothing (`unchanged`) when the
   * stored record is this record and every File it names is stored; otherwise
   * writes the entry, the `files` the store does not hold yet and drops the
   * Files the previous entry named that the new one does not (`written`).
   * The result carries the revision the store holds afterwards.
   * Writes nothing (`stale`) when `epoch` is not the stored clear epoch,
   * compared in this same transaction: the entry belongs to data that a clear
   * (sign-out in any tab) has removed, so it cannot bring that draft back. No
   * clock is involved.
   */
  saveDraft: (
    entry: PersistedEntry,
    files: Map<string, File>,
    capBytes: number,
    epoch: number,
  ) => Promise<SaveDraftResult>
  /**
   * Deletes the entry and the Files it names, unless a guard (each checked in
   * the same transaction) refuses: `expectedRevision` is not the stored
   * entry's, so another tab that saved meanwhile keeps its draft; `epoch` is not
   * the stored clear epoch, so a clear happened and the key may now hold the
   * next account's draft. Resolves `true` when the epoch refused (`stale`).
   */
  deleteDraft: (key: string, guard?: DeleteDraftGuard) => Promise<boolean>
  /** Deletes the Files no entry names: left by an interrupted older write. */
  sweepOrphanFiles: () => Promise<void>
  /**
   * The clear epoch: a count of the clears, 0 for a database never cleared.
   * Read it BEFORE the data it will guard (a clear in between then makes the
   * saves stale, never wrongly valid).
   */
  getEpoch: () => Promise<number>
  /**
   * Both the entries and the files, and raises the epoch by one in the same
   * transaction. Returns the new epoch.
   */
  clear: () => Promise<number>
}

// -- Draft <-> record --------------------------------------------------------

const storeAttachment = (
  attachment: DraftAttachment,
  keepUploadId: boolean,
): StoredAttachment =>
  attachment.kind === "library"
    ? attachment
    : {
        kind: "local",
        id: attachment.id,
        file: attachment.file,
        uploadId: keepUploadId ? attachment.uploadId : null,
      }

const storeContent = (
  content: { text: string; attachments: readonly DraftAttachment[] },
  keepUploadIds: boolean,
): StoredContent => ({
  text: content.text,
  attachments: content.attachments.map((attachment) =>
    storeAttachment(attachment, keepUploadIds),
  ),
})

export const recordFromDraft = (draft: ComposerDraft): DraftRecord => ({
  ...storeContent(draft, false),
  batch: draft.batch
    ? {
        ...storeContent(draft.batch, true),
        batchId: draft.batch.batchId,
        target: draft.batch.target,
        parts: draft.batch.parts,
        confirmedParts: draft.batch.confirmedParts,
      }
    : null,
  recovery: draft.recovery
    ? { ...storeContent(draft.recovery, true), target: draft.recovery.target }
    : null,
  ...(draft.replyDestination
    ? { replyDestination: draft.replyDestination }
    : {}),
})

const attachmentsOf = <A>(record: DraftRecord<A>): A[] => [
  ...record.attachments,
  ...(record.batch?.attachments ?? []),
  ...(record.recovery?.attachments ?? []),
]

const mapAttachments = <From, To>(
  record: DraftRecord<From>,
  map: (attachments: From[]) => To[],
): DraftRecord<To> => ({
  ...record,
  attachments: map(record.attachments),
  batch: record.batch && {
    ...record.batch,
    attachments: map(record.batch.attachments),
  },
  recovery: record.recovery && {
    ...record.recovery,
    attachments: map(record.recovery.attachments),
  },
})

/** The ids of the Files a persisted record refers to. */
export const fileIdsOf = (record: PersistedRecord): Set<string> =>
  new Set(
    attachmentsOf(record).flatMap((attachment) =>
      attachment.kind === "local" ? [attachment.id] : [],
    ),
  )

/** Splits a record into what the entry keeps (ids only) and the Files, by id. */
export const persistRecord = (
  record: DraftRecord,
): { persisted: PersistedRecord; files: Map<string, File> } => {
  const files = new Map<string, File>()
  const persisted = mapAttachments(record, (attachments) =>
    attachments.map((attachment): PersistedAttachment => {
      if (attachment.kind === "library") {
        return attachment
      }
      files.set(attachment.id, attachment.file)
      return {
        kind: "local",
        id: attachment.id,
        uploadId: attachment.uploadId,
      }
    }),
  )
  return { persisted, files }
}

const isRecordEmpty = (record: DraftRecord): boolean =>
  !hasContent(record) && record.batch === null && record.recovery === null

const restoreAttachment = (stored: StoredAttachment): DraftAttachment => {
  if (stored.kind === "library") {
    return stored
  }
  const local = createLocalAttachment(stored.file, stored.id)
  return stored.uploadId === null
    ? local
    : {
        ...local,
        status: LOCAL_ATTACHMENT_STATUSES.uploaded,
        percent: 100,
        uploadId: stored.uploadId,
      }
}

const restoreContent = (content: StoredContent) => ({
  text: content.text,
  attachments: content.attachments.map(restoreAttachment),
})

/**
 * The draft a reload brings back. A batch that was not handed off yet returns
 * to the composer, ahead of what was typed meanwhile. A batch that was handed
 * off may have reached the customer: its unconfirmed parts come back as a
 * `recovery` and nothing is sent by itself.
 */
export const draftFromRecord = (record: DraftRecord): ComposerDraft => {
  const base: ComposerDraft = {
    ...createComposerDraft(),
    ...restoreContent(record),
    recovery: record.recovery
      ? { ...restoreContent(record.recovery), target: record.recovery.target }
      : null,
    replyDestination: record.replyDestination ?? null,
  }
  if (!record.batch) {
    return base
  }
  const batch: ComposerBatch = {
    ...restoreContent(record.batch),
    batchId: record.batch.batchId,
    target: record.batch.target,
    parts: record.batch.parts,
    confirmedParts: record.batch.confirmedParts,
  }
  return releaseBatch(
    {
      ...base,
      phase: batch.parts ? COMPOSER_PHASES.sending : COMPOSER_PHASES.uploading,
      batch,
    },
    batch.batchId,
    batch.confirmedParts,
    { mayHaveBeenSent: batch.parts !== null },
  )
}

const fileBytes = (attachments: readonly StoredAttachment[]): number =>
  attachments.reduce(
    (total, attachment) =>
      total + (attachment.kind === "local" ? attachment.file.size : 0),
    0,
  )

const recordBytes = (record: DraftRecord): number =>
  fileBytes(attachmentsOf(record))

// -- Storage -----------------------------------------------------------------

export const SAVE_RESULTS = {
  stored: "stored",
  /** Kept only in this tab: closing it loses the draft. */
  memoryOnly: "memoryOnly",
  /** Not written: the drafts were cleared (sign-out) after this save was asked. */
  discarded: "discarded",
} as const
export type SaveResult = (typeof SAVE_RESULTS)[keyof typeof SAVE_RESULTS]

type Tombstone = { conversationId: string; revision: string }

/** A draft's storage key with the conversation it belongs to. */
type DraftIdentityKey = Pick<StoredEntry, "key" | "conversationId">

export type ComposerDraftStorage = {
  save: (identity: DraftIdentity, record: DraftRecord) => Promise<SaveResult>
  /**
   * The composer accepted a change for the conversation's draft, before any
   * debounce or restore delays its `save`. Synchronous and keyed by the
   * conversation alone, because provenance must be recorded when the content
   * appears, even while the user and the workspace are not known yet: if the
   * session epoch is not known then, the conversation predates it and every
   * draft of it stays memory-only for the tab's life. It also counts as
   * content for the failed-read retry rule.
   */
  noteEdit: (conversationId: string) => void
  load: (identity: DraftIdentity) => Promise<DraftRecord | null>
  remove: (identity: DraftIdentity) => Promise<void>
  /** Sign-out and account deletion: nothing of anyone stays on this computer. */
  clearAll: () => Promise<number | undefined>
  /**
   * This tab learned that another tab cleared everything (the broadcast, or a
   * save or delete the database refused for its epoch). A clear is a session
   * boundary: everything this tab holds belongs to the account that left, so it
   * is dropped (memory-only drafts, every save and delete asked before now) and
   * the storage becomes terminal: no operation reaches the database again, the
   * tab is expected to reload. Storage itself is the other tab's to clear.
   * Idempotent: the listeners are told once.
   */
  invalidate: () => void
  /** Runs `listener` once, when {@link invalidate} first runs. Returns the way to stop. */
  onInvalidated: (listener: () => void) => () => void
  /**
   * Counts the clears (sign-out here or in another tab). A caller that waits
   * for something (a read, a file check) notes it first and drops the result
   * when it moved: the result belongs to the account that was cleared.
   */
  clearGeneration: () => number
  /** A different user opened the Inbox: the others' drafts go. */
  discardOtherUsers: (userId: string) => Promise<void>
  purgeExpired: () => Promise<void>
  /** Whether closing the tab would lose a draft the browser could not keep. */
  hasMemoryOnlyWork: () => boolean
}

export type ComposerDraftStorageOptions = {
  /** `null`: no IndexedDB here, everything stays in memory. */
  backend: DraftBackend | null
  now: () => number
  maxAgeMs?: number
  capBytes?: number
}

export const createComposerDraftStorage = ({
  backend,
  now,
  maxAgeMs = DRAFT_MAX_AGE_MS,
  capBytes = DRAFT_STORAGE_CAP_BYTES,
}: ComposerDraftStorageOptions): ComposerDraftStorage => {
  const memory = new Map<string, StoredEntry>()
  /**
   * The clear epoch the data in this tab belongs to: the SESSION epoch, read
   * once when the storage starts, before any draft of this tab exists. Every
   * save carries it and the database refuses a save whose epoch is not the
   * stored one (`stale` -> `discarded`): such a save was asked for data of an
   * account that a clear removed, e.g. by a background tab that has not yet
   * heard another tab's clear. It is replaced only by this tab's own
   * `clearAll`. A clear learned from elsewhere (the broadcast, or a save or
   * delete the database refused for its epoch, which is proof of a clear this
   * tab missed) invalidates the tab for good: nothing is adopted, nothing is
   * written.
   */
  let epoch: number | undefined
  /**
   * Whether the disk is usable by this tab: only once the session epoch is
   * established ("known"), and then only for content that came after that
   * point. "reading": the read is in flight; "failed": it failed, so the tab
   * cannot tell which account's clears its content predates (an epoch read
   * later could be newer than the content and would promote old data to it).
   * A failed tab is pure memory: it reads nothing from the disk, writes nothing
   * to it and never claims to have deleted from it.
   */
  let epochState: "reading" | "known" | "failed" = backend ? "reading" : "known"
  /**
   * Conversations edited, saved or removed while the epoch read was in flight.
   * That content predates the epoch: a clear another tab ran meanwhile and this
   * tab missed would make the delayed read return the NEW epoch, and the old
   * content would be written (or its delete would hit the next account's
   * draft) under it. They are tracked by conversation, not by key, because an
   * edit is accepted before the user (and so the key) is known. They stay
   * memory-only for the tab's life; a later save does not make them
   * trustworthy, because the disk copy it would replace still belongs to the
   * unknown epoch.
   */
  const predatingConversations = new Set<string>()
  /**
   * Keys whose delete the disk refused: the stale copy is still there. This tab
   * never restores it (load returns nothing for the key) and reports
   * memory-only work until a later delete succeeds or a save replaces it. A
   * tombstone remembers the `revision` of the copy it meant to
   * delete, taken from {@link knownRevisions} before the delete was tried: if
   * another tab saved since, the retry leaves that draft alone.
   */
  const tombstones = new Map<string, Tombstone>()
  /**
   * Per key, the `revision` of the disk copy this tab last saved or loaded.
   * Read before a delete is tried (never after it failed, when the disk may
   * already hold another tab's newer draft) and unchanged across retries.
   * A key without an entry is one whose disk copy this tab does not know to be
   * its own (never saved or loaded, or a delete was refused because another
   * tab's newer copy is there): a delete of it is never sent, so it can never
   * become an unconditional delete.
   */
  const knownRevisions = new Map<string, string>()
  /** This tab accepted a save: a failed read is no longer retried (see `ensureEpoch`). */
  let hasHadContent = false
  /** Bumped by every clear: a save asked in an earlier one is dropped. */
  let clearGeneration = 0
  /** Terminal: another tab cleared the drafts (see `invalidate`). */
  let isInvalidated = false
  const readSessionEpoch = (store: DraftBackend): Promise<void> => {
    epochState = "reading"
    return store.getEpoch().then(
      (read) => {
        // A clear of this tab or another tab's broadcast came first: its
        // answer is not ours any more.
        if (clearGeneration === 0 && epoch === undefined) {
          epoch = read
        }
        epochState = "known"
      },
      () => {
        if (epoch === undefined) {
          epochState = "failed"
        }
      },
    )
  }
  let epochRead: Promise<void> = backend
    ? readSessionEpoch(backend)
    : Promise.resolve()
  /**
   * Every operation starts here. A failed read is retried only while the tab
   * has never accepted content: then nothing predates the new read. Content
   * saved while the retry is in flight is marked like content saved during the
   * first read.
   */
  const ensureEpoch = async (): Promise<void> => {
    await epochRead
    if (backend && epochState === "failed" && !hasHadContent) {
      epochRead = readSessionEpoch(backend)
      await epochRead
    }
  }
  const isDiskUsable = (conversationId: string): boolean =>
    epochState === "known" && !predatingConversations.has(conversationId)
  /** Notes an edit, save or remove asked now, before the epoch is established. */
  const noteAsked = (conversationId: string, isContent: boolean): void => {
    hasHadContent ||= isContent
    if (epochState === "reading") {
      predatingConversations.add(conversationId)
    }
  }
  /**
   * Every operation waits for the one before it: a save that first reads the
   * stored sizes must not finish after a later remove or clear and bring a
   * deleted draft back. A failed operation does not stop the ones after it.
   */
  let tail: Promise<unknown> = Promise.resolve()
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = tail.then(async () => {
      await retryUndeleted()
      return operation()
    })
    tail = result.catch(() => undefined)
    return result
  }
  const isExpired = (entry: { updatedAt: number }): boolean =>
    now() - entry.updatedAt > maxAgeMs

  /** Runs a backend call; a storage error becomes `fallback`. */
  const attempt = async <T>(
    call: (store: DraftBackend) => Promise<T>,
    fallback: T,
  ): Promise<T> => {
    if (!backend || isInvalidated) {
      return fallback
    }
    try {
      return await call(backend)
    } catch {
      return fallback
    }
  }

  const invalidatedListeners = new Set<() => void>()
  const invalidate = (): void => {
    if (isInvalidated) {
      return
    }
    isInvalidated = true
    clearGeneration += 1
    memory.clear()
    tombstones.clear()
    knownRevisions.clear()
    for (const listener of invalidatedListeners) {
      listener()
    }
  }

  /**
   * The session epoch. `undefined` when a clear happened meanwhile (its answer
   * is not ours) or when it is unknown ({@link epochState} failed): nothing is
   * written then.
   */
  const currentEpoch = async (askedIn: number): Promise<number | undefined> => {
    await ensureEpoch()
    return askedIn === clearGeneration ? epoch : undefined
  }

  /**
   * Deletes a key of the data this tab holds, fenced by the epoch: after a clear
   * the key may hold the next account's draft. Skipped when a clear happened
   * since `askedIn` (it removed the data already); refused (`stale`) when the
   * tab missed one. Always conditional on the revision of a copy this tab saved
   * or loaded: with no known revision nothing is sent (the disk copy is not
   * known to be ours, and the tab has nothing of its own there to remove).
   */
  const deleteStored = async (
    { key, conversationId }: DraftIdentityKey,
    askedIn: number,
    expectedRevision?: string,
  ): Promise<void> => {
    if (!backend || isInvalidated || askedIn !== clearGeneration) {
      return
    }
    // Taken before the delete: after a failure the disk may hold a newer copy.
    const revision = expectedRevision ?? knownRevisions.get(key)
    try {
      const savedEpoch = await currentEpoch(askedIn)
      if (savedEpoch === undefined || !isDiskUsable(conversationId)) {
        return
      }
      if (revision === undefined) {
        // Nothing is deleted, but a clear this tab missed is still proven.
        if ((await backend.getEpoch()) !== savedEpoch) {
          invalidate()
        }
        return
      }
      const isStale = await backend.deleteDraft(key, {
        epoch: savedEpoch,
        expectedRevision: revision,
      })
      // Done, or refused because another tab's newer copy is there: either way
      // this tab no longer knows the disk copy, so later deletes are not sent
      // and the newer copy is loaded normally.
      tombstones.delete(key)
      knownRevisions.delete(key)
      if (isStale) {
        invalidate()
      }
    } catch {
      if (askedIn === clearGeneration && revision !== undefined) {
        const known = tombstones.get(key)
        tombstones.set(key, {
          conversationId,
          revision: known ? known.revision : revision,
        })
      }
    }
  }

  /** The next storage operation tries again the deletes the disk refused. */
  const retryUndeleted = async (): Promise<void> => {
    const askedIn = clearGeneration
    for (const [key, { conversationId, revision }] of [...tombstones]) {
      await deleteStored({ key, conversationId }, askedIn, revision)
    }
  }

  const removeNow = async (
    identity: DraftIdentity,
    askedIn: number,
  ): Promise<void> => {
    const key = draftKey(identity)
    memory.delete(key)
    await deleteStored(
      { key, conversationId: identity.conversationId },
      askedIn,
    )
  }

  const keepInMemory = async (
    entry: StoredEntry,
    askedIn: number,
  ): Promise<SaveResult> => {
    // Cleared while the write was running: the old account's draft stays nowhere.
    if (askedIn !== clearGeneration) {
      return SAVE_RESULTS.discarded
    }
    memory.set(entry.key, entry)
    // An older stored copy would come back stale after a reload.
    await deleteStored(entry, askedIn)
    // A refused delete ran the tab's clear path: the memory copy went with it.
    return askedIn === clearGeneration
      ? SAVE_RESULTS.memoryOnly
      : SAVE_RESULTS.discarded
  }

  const saveNow = async (
    identity: DraftIdentity,
    record: DraftRecord,
    askedIn: number,
  ): Promise<SaveResult> => {
    if (isInvalidated) {
      return SAVE_RESULTS.discarded
    }
    if (isRecordEmpty(record)) {
      await removeNow(identity, askedIn)
      if (askedIn !== clearGeneration) {
        return SAVE_RESULTS.discarded
      }
      // A disk copy this tab may not delete can come back after a reload.
      const key = draftKey(identity)
      return backend &&
        (!isDiskUsable(identity.conversationId) || tombstones.has(key))
        ? SAVE_RESULTS.memoryOnly
        : SAVE_RESULTS.stored
    }
    const key = draftKey(identity)
    const { persisted, files } = persistRecord(record)
    const entry: StoredEntry = {
      ...identity,
      key,
      updatedAt: now(),
      revision: crypto.randomUUID(),
      bytes: recordBytes(record),
      record,
    }
    if (!backend) {
      return keepInMemory(entry, askedIn)
    }
    try {
      const savedEpoch = await currentEpoch(askedIn)
      if (!isDiskUsable(identity.conversationId)) {
        return await keepInMemory(entry, askedIn)
      }
      // Cleared while the epoch was read: nothing of this save may be written.
      if (savedEpoch === undefined) {
        return SAVE_RESULTS.discarded
      }
      const { outcome, revision } = await backend.saveDraft(
        { ...entry, record: persisted },
        files,
        capBytes,
        savedEpoch,
      )
      if (outcome === SAVE_DRAFT_OUTCOMES.stale) {
        invalidate()
        return SAVE_RESULTS.discarded
      }
      if (outcome === SAVE_DRAFT_OUTCOMES.overCap) {
        return await keepInMemory(entry, askedIn)
      }
      // Cleared here while the transaction ran: the clear that follows in the
      // queue removes what it wrote (or the epoch refused it); nothing to undo.
      if (askedIn !== clearGeneration) {
        return SAVE_RESULTS.discarded
      }
      memory.delete(key)
      tombstones.delete(key)
      // The revision the store holds: an `unchanged` save kept the older one.
      if (revision !== undefined) {
        knownRevisions.set(key, revision)
      }
      return SAVE_RESULTS.stored
    } catch {
      return await keepInMemory(entry, askedIn)
    }
  }

  /**
   * The stored entry with its Files back. A File that is gone is left out
   * (the attachment is dropped); the text and the other Files stay.
   */
  const readStored = async (
    store: DraftBackend,
    key: string,
  ): Promise<StoredEntry | undefined> => {
    const stored = await store.getDraft(key)
    if (!stored) {
      return
    }
    const { entry, files } = stored
    const record = mapAttachments(entry.record, (attachments) =>
      attachments.flatMap((attachment): StoredAttachment[] => {
        if (attachment.kind === "library") {
          return [attachment]
        }
        const stored = files.get(attachment.id)
        return stored ? [{ ...attachment, file: stored }] : []
      }),
    )
    // A batch or recovery whose files are all gone and that has no text would
    // restore as an empty notice that can only be discarded.
    return {
      ...entry,
      record: {
        ...record,
        batch: record.batch && hasContent(record.batch) ? record.batch : null,
        recovery:
          record.recovery && hasContent(record.recovery)
            ? record.recovery
            : null,
      },
    }
  }

  const loadNow = async (
    identity: DraftIdentity,
  ): Promise<DraftRecord | null> => {
    const key = draftKey(identity)
    const inMemory = memory.get(key)
    let isDiskSettled = false
    const entry =
      inMemory ??
      (await attempt(async (store) => {
        await ensureEpoch()
        if (!isDiskUsable(identity.conversationId)) {
          return
        }
        if (tombstones.has(key)) {
          // The copy on disk was removed here: never bring it back.
          isDiskSettled = true
          return
        }
        const read = await readStored(store, key)
        isDiskSettled = true
        if (read) {
          knownRevisions.set(key, read.revision)
        }
        return read
      }, undefined))
    // The disk copy was not read (unusable disk, failed read): a later save
    // must not overwrite what this tab never saw.
    if (backend && !inMemory && !isDiskSettled) {
      predatingConversations.add(identity.conversationId)
    }
    if (!entry) {
      return null
    }
    if (isExpired(entry)) {
      // Conditional: another tab may have saved fresh content for this key
      // since the read, and its draft and files must survive.
      memory.delete(key)
      await attempt(
        (store) => store.deleteDraft(key, { expectedRevision: entry.revision }),
        undefined,
      )
      return null
    }
    return entry.record
  }

  const discardWhere = async (
    shouldDiscard: (
      entry: Pick<StoredEntry, "userId" | "updatedAt">,
    ) => boolean,
  ): Promise<void> => {
    for (const [key, entry] of memory) {
      if (shouldDiscard(entry)) {
        memory.delete(key)
      }
    }
    await attempt(async (store) => {
      await ensureEpoch()
      for (const entry of await store.getAllEntries()) {
        if (shouldDiscard(entry)) {
          await store.deleteDraft(entry.key, {
            expectedRevision: entry.revision,
          })
        }
      }
    }, undefined)
  }

  return {
    noteEdit: (conversationId) => {
      noteAsked(conversationId, true)
    },
    save: (identity, record) => {
      noteAsked(identity.conversationId, !isRecordEmpty(record))
      const askedIn = clearGeneration
      return serial(() =>
        askedIn === clearGeneration
          ? saveNow(identity, record, askedIn)
          : Promise.resolve(SAVE_RESULTS.discarded),
      )
    },
    load: (identity) => {
      const askedIn = clearGeneration
      return serial(async () => {
        const record = await loadNow(identity)
        return askedIn === clearGeneration ? record : null
      })
    },
    remove: (identity) => {
      noteAsked(identity.conversationId, false)
      const askedIn = clearGeneration
      return serial(() => removeNow(identity, askedIn))
    },
    invalidate,
    onInvalidated: (listener) => {
      invalidatedListeners.add(listener)
      return () => invalidatedListeners.delete(listener)
    },
    clearGeneration: () => clearGeneration,
    clearAll: () => {
      clearGeneration += 1
      return serial(async () => {
        memory.clear()
        predatingConversations.clear()
        tombstones.clear()
        knownRevisions.clear()
        epoch = await attempt((store) => store.clear(), undefined)
        if (epoch !== undefined) {
          epochState = "known"
        }
        return epoch
      })
    },
    discardOtherUsers: (userId) =>
      serial(() => discardWhere((entry) => entry.userId !== userId)),
    purgeExpired: () =>
      serial(async () => {
        await discardWhere(isExpired)
        await attempt(async (store) => {
          await ensureEpoch()
          await store.sweepOrphanFiles()
        }, undefined)
      }),
    hasMemoryOnlyWork: () => memory.size > 0 || tombstones.size > 0,
  }
}

// -- IndexedDB ---------------------------------------------------------------

const requestResult = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

const transactionDone = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })

const openDatabase = (
  factory: IDBFactory,
  onLost: () => void,
): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, DATABASE_VERSION)
    request.onupgradeneeded = (event) => {
      const database = request.result
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "key" })
      }
      if (!database.objectStoreNames.contains(FILE_STORE_NAME)) {
        database.createObjectStore(FILE_STORE_NAME)
      }
      // Older layouts (development builds only, never shipped) kept the Files
      // inside the entries, or had no `revision` token on them: their entries
      // are dropped (their orphaned Files go with the next sweep).
      if (event.oldVersion >= 1) {
        request.transaction?.objectStore(STORE_NAME).clear()
      }
    }
    request.onsuccess = () => {
      const connection = request.result
      // The browser closed it (storage cleared, another tab upgrading): drop
      // it so the next operation opens a new connection.
      connection.onclose = onLost
      connection.onversionchange = () => {
        connection.close()
        onLost()
      }
      resolve(connection)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error("IndexedDB open was blocked"))
  })

/**
 * Where the clear epoch lives, in the files store (a key no attachment id can
 * take) so it commits with the clear itself and needs no new store or database
 * version. Absent means 0.
 */
const CLEAR_EPOCH_KEY = "__clearEpoch__"

const readEpoch = async (files: IDBObjectStore): Promise<number> =>
  ((await requestResult(files.get(CLEAR_EPOCH_KEY))) as number | undefined) ?? 0

type DraftStores = { entries: IDBObjectStore; files: IDBObjectStore }

/**
 * The browser's IndexedDB as a {@link DraftBackend}; `null` when there is none.
 * The database opens on first use; a failed open is tried again next time.
 */
export const createIndexedDbBackend = (
  factory: IDBFactory | undefined,
): DraftBackend | null => {
  if (!factory) {
    return null
  }
  let opened: Promise<IDBDatabase> | null = null
  const database = (): Promise<IDBDatabase> => {
    if (opened) {
      return opened
    }
    // A connection that is lost or failed only resets the cache if it is still
    // the cached one, so a late event of an old connection cannot drop a new one.
    const forget = () => {
      if (opened === connecting) {
        opened = null
      }
    }
    const connecting: Promise<IDBDatabase> = openDatabase(
      factory,
      forget,
    ).catch((error: unknown) => {
      forget()
      throw error
    })
    opened = connecting
    return connecting
  }
  /**
   * One readwrite transaction over both stores. `change` may await only
   * IndexedDB requests (anything else lets the transaction commit early); if
   * it throws, nothing is written.
   */
  const transact = async (
    change: (stores: DraftStores) => Promise<void>,
  ): Promise<void> => {
    const transaction = (await database()).transaction(
      [STORE_NAME, FILE_STORE_NAME],
      "readwrite",
    )
    const done = transactionDone(transaction)
    try {
      await change({
        entries: transaction.objectStore(STORE_NAME),
        files: transaction.objectStore(FILE_STORE_NAME),
      })
    } catch (error) {
      try {
        transaction.abort()
      } catch {
        // Already finished or aborted.
      }
      await done.catch(() => undefined)
      throw error
    }
    await done
  }
  return {
    getDraft: async (key) => {
      const transaction = (await database()).transaction(
        [STORE_NAME, FILE_STORE_NAME],
        "readonly",
      )
      const entries = transaction.objectStore(STORE_NAME)
      const fileStore = transaction.objectStore(FILE_STORE_NAME)
      const entry = (await requestResult(entries.get(key))) as
        | PersistedEntry
        | undefined
      if (!entry) {
        return
      }
      // Same transaction: the snapshot cannot change between these reads.
      const files = new Map<string, File>()
      for (const id of fileIdsOf(entry.record)) {
        const stored = (await requestResult(fileStore.get(id))) as
          | File
          | undefined
        if (stored) {
          files.set(id, stored)
        }
      }
      return { entry, files }
    },
    getAllEntries: async () =>
      (await requestResult(
        (
          await database()
        )
          .transaction(STORE_NAME, "readonly")
          .objectStore(STORE_NAME)
          .getAll(),
      )) as PersistedEntry[],
    getEpoch: async () =>
      await readEpoch(
        (await database())
          .transaction(FILE_STORE_NAME, "readonly")
          .objectStore(FILE_STORE_NAME),
      ),
    saveDraft: async (entry, files, capBytes, epoch) => {
      let result: SaveDraftResult = draftSaveResult(
        SAVE_DRAFT_OUTCOMES.written,
        entry,
        undefined,
      )
      await transact(async (stores) => {
        if ((await readEpoch(stores.files)) !== epoch) {
          result = draftSaveResult(SAVE_DRAFT_OUTCOMES.stale, entry, undefined)
          return
        }
        const stored = (await requestResult(
          stores.entries.getAll(),
        )) as PersistedEntry[]
        const previous = stored.find((candidate) => candidate.key === entry.key)
        const heldFileIds = new Set<string>()
        for (const id of files.keys()) {
          if ((await requestResult(stores.files.count(id))) > 0) {
            heldFileIds.add(id)
          }
        }
        result = draftSaveResult(
          decideDraftSave({ entry, previous, stored, heldFileIds, capBytes }),
          entry,
          previous,
        )
        if (result.outcome !== SAVE_DRAFT_OUTCOMES.written) {
          return
        }
        for (const [id, file] of files) {
          if (!heldFileIds.has(id)) {
            await requestResult(stores.files.put(file, id))
          }
        }
        await requestResult(stores.entries.put(entry))
        for (const id of previous ? fileIdsOf(previous.record) : []) {
          if (!files.has(id)) {
            await requestResult(stores.files.delete(id))
          }
        }
      })
      return result
    },
    deleteDraft: async (key, guard) => {
      let isStale = false
      await transact(async (stores) => {
        if (
          guard?.epoch !== undefined &&
          (await readEpoch(stores.files)) !== guard.epoch
        ) {
          isStale = true
          return
        }
        const entry = (await requestResult(stores.entries.get(key))) as
          | PersistedEntry
          | undefined
        if (
          !entry ||
          (guard?.expectedRevision !== undefined &&
            entry.revision !== guard.expectedRevision)
        ) {
          return
        }
        await requestResult(stores.entries.delete(key))
        for (const id of fileIdsOf(entry.record)) {
          await requestResult(stores.files.delete(id))
        }
      })
      return isStale
    },
    sweepOrphanFiles: () =>
      transact(async (stores) => {
        const referenced = new Set(
          (
            (await requestResult(stores.entries.getAll())) as PersistedEntry[]
          ).flatMap((entry) => [...fileIdsOf(entry.record)]),
        )
        const ids = (await requestResult(stores.files.getAllKeys())) as string[]
        for (const id of ids) {
          if (id !== CLEAR_EPOCH_KEY && !referenced.has(id)) {
            await requestResult(stores.files.delete(id))
          }
        }
      }),
    clear: async () => {
      let next = 0
      await transact(async (stores) => {
        next = (await readEpoch(stores.files)) + 1
        await requestResult(stores.entries.clear())
        await requestResult(stores.files.clear())
        await requestResult(stores.files.put(next, CLEAR_EPOCH_KEY))
      })
      return next
    },
  }
}

let shared: ComposerDraftStorage | undefined

/** Forgets the page's storage: the next `getComposerDraftStorage` opens a new one (a reload does this in a browser). */
export const resetComposerDraftStorage = (): void => {
  shared = undefined
}

/** The page's storage: IndexedDB when the browser has it, memory otherwise. */
export const getComposerDraftStorage = (): ComposerDraftStorage => {
  shared ??= createComposerDraftStorage({
    backend: createIndexedDbBackend(globalThis.indexedDB),
    now: Date.now,
  })
  return shared
}
