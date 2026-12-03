import type {
  TemporaryFileErrorCode,
  TemporaryFilePurpose,
} from "@chatbotx.io/database/partials"
import type { TemporaryFileModel } from "@chatbotx.io/database/types"

/** Who a staged file belongs to: the workspace, and the inbox for an inbox-scoped purpose. */
export type TemporaryFileScope = { workspaceId: string; inboxId?: string }

/** What the client declares about a file before it uploads it. */
export type TemporaryFileInput = { fileName: string; sizeBytes: number }

/**
 * What a failed delivery means for the row:
 * - `notApplied`: the destination provably did not take the file (a request
 *   never sent, a rate limit). The job retries.
 * - `maybeApplied`: it may have taken it (a timeout, a dropped connection, a
 *   5xx, an unreadable answer, a duplicate name). The file is never sent again:
 *   `findDeliveredIds` settles the row instead.
 * - `rejected`: the destination refused the file itself. Final (`contentRejected`).
 * - `refused`: it refused the call (access, terms, onboarding, target). Final,
 *   with the code `refusalErrorCode` names.
 */
export type TemporaryFileFailureClass =
  | "notApplied"
  | "maybeApplied"
  | "rejected"
  | "refused"

/**
 * How long a purpose's files wait at each step. Written into the row's
 * deadlines when the row is written, so a change applies to new work only.
 */
export type TemporaryFilePolicy = {
  /** From creation until an upload that was never completed expires. */
  uploadAllowanceMs: number
  /** A claim's lease: longer than the longest delivery, so a live attempt never loses it. */
  leaseMs: number
  /** How long a `queued` file waits before recovery looks for its lost or stuck job. */
  recoveryDelayMs: number
  /** After the last presigned PUT signature expired, a storage delete is final. */
  latePutGuardMs: number
  /** How long a file that never reached the destination is kept for its history. */
  failureRetentionMs: number
  /** How long a file the destination no longer holds is kept after its removal. */
  removedRetentionMs: number
}

/** The errors the generic flow raises, in the destination's own words and codes. */
type TemporaryFileDestinationErrors = {
  /** The staged file does not exist for this owner. */
  notFound: () => Error
  /** The inbox holds as many unfinished files as the limits allow. */
  tooManyFiles: () => Error
  fileTooLarge: (maxBytes: number) => Error
  /** The admission lock could not be taken. */
  busy: () => Error
}

// Members that take a `TTarget` are declared as methods on purpose: method
// parameters are bivariant, so a `TemporaryFileDestination<MyTarget>` fits the
// `TemporaryFileDestinations` map, whose entries have an opaque target.

/**
 * What the API side of a destination needs: validating the declared file,
 * admission limits, the target the files go to and how to ask it what it holds.
 * Free of vendor runtime code, so the builder (and its Edge bundle) can use it.
 */
export type TemporaryFileIntake<TTarget = unknown> = {
  readonly purpose: TemporaryFilePurpose
  /** `inbox`: every file belongs to an inbox (and goes with it); `workspace`: none does. */
  readonly ownerScope: "inbox" | "workspace"
  /** The largest object the destination accepts; the stored object is checked against it. */
  readonly maxBytes: number
  /** Unfinished files one inbox (inbox-scoped purposes) and one workspace may hold of this purpose. */
  readonly limits: { perInbox: number; perWorkspace: number }
  readonly policy: TemporaryFilePolicy
  readonly errors: TemporaryFileDestinationErrors
  /**
   * Validates the declared file (name, type) and names it for the destination:
   * the name is unique within `scopeKey` and is what `findDeliveredIds` matches.
   * Throws the feature's own validation error.
   */
  validate: (input: TemporaryFileInput) => {
    destinationName: string
    mimeType: string
  }
  /** The destination's namespace for the target (for Meta, the number's id); names are unique within it. */
  scopeKey(target: TTarget): string
  /** The target of the owner; throws "not found" for an owner the destination does not cover. */
  requireTarget: (scope: TemporaryFileScope) => Promise<TTarget>
  /** The same, `null` once the target is gone (a disconnected channel): the file is then ended as unavailable. */
  findTarget: (scope: TemporaryFileScope) => Promise<TTarget | null>
  /** The destination's ids of the files it holds under `destinationName`: one is delivered, none is unknown. */
  findDeliveredIds(target: TTarget, destinationName: string): Promise<string[]>
  /** Runs once a file counts as delivered (drop a cache that counts it). */
  afterDelivered?: (file: TemporaryFileModel) => Promise<void>
}

/**
 * What the worker needs on top: sending the bytes and reading the destination's
 * refusals. `TContent` is the stream the destination reads; the worker passes a
 * Node `Readable` (this package keeps Node built-ins out of its import graph, so
 * the type is not named here).
 */
type TemporaryFileDelivery<TTarget = unknown, TContent = unknown> = {
  /**
   * Sends the file to the destination and returns its id. `content` is the
   * stored object, streamed and never held whole; it carries exactly
   * `file.sizeBytes` bytes.
   */
  deliver(input: {
    target: TTarget
    file: TemporaryFileModel
    content: TContent
  }): Promise<string>
  classifyFailure: (error: unknown) => TemporaryFileFailureClass
  /** The code a `refused` file ends with. */
  refusalErrorCode: (error: unknown) => TemporaryFileErrorCode
}

/** A feature's way to stage and deliver files; see `TemporaryFileDestinations`. */
export type TemporaryFileDestination<
  TTarget = unknown,
  TContent = unknown,
> = TemporaryFileIntake<TTarget> & TemporaryFileDelivery<TTarget, TContent>

/**
 * Every purpose has one destination, so a new `TemporaryFilePurpose` fails to
 * compile until its destination is registered where the worker builds this map.
 */
export type TemporaryFileDestinations = Record<
  TemporaryFilePurpose,
  TemporaryFileDestination
>
