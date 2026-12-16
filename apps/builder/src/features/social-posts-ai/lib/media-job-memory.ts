import { AI_MEDIA_JOB_REPLAY_WINDOW_MS } from "@chatbotx.io/database/partials"
import { z } from "zod"
import type { createMediaRequest } from "../schema"
import { keysWithPrefix, readJson, writeJson, writeText } from "./browser-store"

export type MediaJobKind = "image" | "video" | "carousel" | "aiVideo"

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never

/** What one press asks `createMedia` for: the server's request, without the key (the press makes it). */
export type MediaCreationRequest = DistributiveOmit<
  z.input<typeof createMediaRequest>,
  "idempotencyKey"
>

/** What the seller may add to an AI image press: a look, and their own description of the picture. */
export type ImageDrawOptions = Partial<
  Pick<
    Extract<MediaCreationRequest, { kind: "image" }>,
    "direction" | "prompt" | "style"
  >
>

/**
 * The AI media job a post is waiting on, kept in this tab's session storage so
 * closing and reopening the flow or the composer shows the same job's progress
 * instead of starting (and paying for) another. It is written BEFORE the
 * request is sent: a screen that closes while the request is in flight finds
 * `idempotencyKey` and `request` and sends the same call again, and the server
 * returns the job it already made. A request this code did not write is refused
 * by the server like any other and then forgotten.
 */
const entrySchema = z.object({
  /** What the screen needs back when the job is ready (the media it saw when the seller pressed). */
  context: z.string(),
  idempotencyKey: z.string(),
  jobId: z.string().nullable(),
  request: z
    .custom<MediaCreationRequest>(
      (value) => typeof value === "object" && value !== null && "kind" in value,
    )
    .nullable(),
  startedAt: z.number(),
})
export type MediaJobEntry = z.infer<typeof entrySchema>

const KEY_PREFIX = (workspaceId: string) => `posts-ai-media-job:${workspaceId}:`

/** `scope` is the post's id, or a key of its own for a post that is not saved yet. */
const keyOf = (workspaceId: string, scope: string, kind: MediaJobKind) =>
  `${KEY_PREFIX(workspaceId)}${scope}:${kind}`

const KINDS: readonly MediaJobKind[] = ["image", "video", "carousel", "aiVideo"]

export const rememberMediaJob = (
  workspaceId: string,
  scope: string,
  kind: MediaJobKind,
  entry: MediaJobEntry,
): void => writeJson(keyOf(workspaceId, scope, kind), entry)

export const readMediaJob = (
  workspaceId: string,
  scope: string,
  kind: MediaJobKind,
): MediaJobEntry | null =>
  readJson(keyOf(workspaceId, scope, kind), entrySchema)

export const forgetMediaJob = (
  workspaceId: string,
  scope: string,
  kind: MediaJobKind,
): void => writeText(keyOf(workspaceId, scope, kind), null)

/** Every job of a post that has no id yet, dropped (the seller left without saving it). */
export const forgetMediaJobs = (workspaceId: string, scope: string): void => {
  for (const kind of KINDS) {
    forgetMediaJob(workspaceId, scope, kind)
  }
}

/** A post that was not saved gets its id: its jobs follow it, those of its single pages (`scope:page`) too. */
export const moveMediaJobs = (
  workspaceId: string,
  from: string,
  to: string,
): void => {
  for (const { entry, kind, scope } of entriesOf(workspaceId)) {
    if (scope === from || scope.startsWith(`${from}:`)) {
      const moved = `${to}${scope.slice(from.length)}`
      rememberMediaJob(workspaceId, moved, kind, entry)
      forgetMediaJob(workspaceId, scope, kind)
    }
  }
}

/** A margin so a request sent again is still inside the server's replay window when it arrives. */
const RESEND_MARGIN_MS = 30_000

/** Every remembered entry of the workspace, with the scope and kind it is stored under. */
const entriesOf = (
  workspaceId: string,
): { entry: MediaJobEntry; kind: MediaJobKind; scope: string }[] => {
  const prefix = KEY_PREFIX(workspaceId)
  return keysWithPrefix(prefix).flatMap((key) => {
    const kind = KINDS.find((item) => key.endsWith(`:${item}`))
    if (!kind) {
      return []
    }
    const scope = key.slice(prefix.length, key.length - kind.length - 1)
    const entry = readMediaJob(workspaceId, scope, kind)
    return entry ? [{ entry, kind, scope }] : []
  })
}

/**
 * The entry that holds the request with this key, wherever it is stored now:
 * a post saved since the press moved it to the post's id.
 */
const findEntryByKey = (
  workspaceId: string,
  kind: MediaJobKind,
  idempotencyKey: string,
) =>
  entriesOf(workspaceId).find(
    (item) =>
      item.kind === kind && item.entry.idempotencyKey === idempotencyKey,
  ) ?? null

/**
 * Records the job id the server answered for the request with this key, where
 * that request is remembered now. Nothing is written when no entry holds the
 * key any more (the screen closed unsaved), so an answer never leaves an
 * orphan behind.
 */
export const attachJobIdToRequest = (
  workspaceId: string,
  kind: MediaJobKind,
  idempotencyKey: string,
  jobId: string,
): MediaJobEntry | null => {
  const found = findEntryByKey(workspaceId, kind, idempotencyKey)
  if (!found) {
    return null
  }
  const next = { ...found.entry, jobId }
  rememberMediaJob(workspaceId, found.scope, kind, next)
  return next
}

/**
 * What the screen saw when the request with this key was pressed, as it is
 * remembered NOW: a save may have rewritten it (`remapMediaJobContexts`) after
 * the hook read the entry, and the screen's own state changed with it.
 */
export const contextOfRequest = (
  workspaceId: string,
  kind: MediaJobKind,
  idempotencyKey: string,
): string | null =>
  findEntryByKey(workspaceId, kind, idempotencyKey)?.entry.context ?? null

/**
 * Forgets the entry of a request the server refused, wherever it is stored
 * now. A refused request left behind with its key would be sent again when the
 * screen opens, starting a job nobody pressed for.
 */
export const forgetMediaJobByRequest = (
  workspaceId: string,
  kind: MediaJobKind,
  idempotencyKey: string,
): void => {
  const found = findEntryByKey(workspaceId, kind, idempotencyKey)
  if (found) {
    forgetMediaJob(workspaceId, found.scope, kind)
  }
}

/**
 * A save turned files known by address (a product's image) into library files.
 * An entry's `context` names the files by `id ?? url`, so it is rewritten with
 * the same mapping: the screen that reopens the post then sees the files it
 * was pressed with, and a finished job is still placed. The one place that
 * rule lives; every save that maps an address to a library file calls it with
 * its `savedFilesOf`, and swaps the same files into its own state.
 */
export const remapMediaJobContexts = (
  workspaceId: string,
  saved: ReadonlyMap<string, { id: string | null }>,
): void => {
  if (saved.size === 0) {
    return
  }
  for (const { entry, kind, scope } of entriesOf(workspaceId)) {
    let names: unknown
    try {
      names = JSON.parse(entry.context)
    } catch {
      continue
    }
    if (
      !(Array.isArray(names) && names.every((name) => typeof name === "string"))
    ) {
      continue
    }
    const mapped = names.map((name: string) => saved.get(name)?.id ?? name)
    if (mapped.some((name, index) => name !== names[index])) {
      rememberMediaJob(workspaceId, scope, kind, {
        ...entry,
        context: JSON.stringify(mapped),
      })
    }
  }
}

/** A request may be sent again with its key only while the server still replays it. */
export const RESEND_WINDOW_MS = AI_MEDIA_JOB_REPLAY_WINDOW_MS - RESEND_MARGIN_MS

/** The media a screen saw, as one string, to tell whether the seller changed it since a press. */
export const mediaSignature = (
  media: readonly { id: string | null; url: string }[],
): string => JSON.stringify(media.map((file) => file.id ?? file.url))
