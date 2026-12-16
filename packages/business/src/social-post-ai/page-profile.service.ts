import {
  PAGE_PROFILE_REBUILD_COOLDOWN_MS,
  type PageProfileData,
  type PageProfileField,
  type PublishDestinationProfileFactsStatus,
  type PublishDestinationProfileStatus,
} from "@chatbotx.io/database/partials"
import {
  type PublishDestinationProfileRef,
  publishDestinationProfileRepository,
  publishDestinationRepository,
} from "@chatbotx.io/database/repositories"
import { toLogSafeError } from "@chatbotx.io/logger"
import {
  enqueueBuildPageProfile,
  PAGE_PROFILE_REFRESH_MS,
} from "@chatbotx.io/worker-config"
import {
  ChatbotXException,
  conflictException,
  notFoundException,
} from "../errors"
import { logger } from "../logger"
import { EMPTY_PAGE_PROFILE_DATA, mergePageProfile } from "./page-profile-merge"
import { emitPageProfileChanged } from "./page-profile-notify"
import {
  collectPageSources,
  isThinPageSources,
  type PageFactsOps,
  type PageSources,
} from "./page-sources"

/** Times a write is read, merged and written again after another writer got in first. */
export const PAGE_PROFILE_MAX_WRITE_ATTEMPTS = 3
export const PAGE_PROFILE_WRITE_CONFLICT_CODE = "pageProfileWriteConflict"

/** Fields the seller can edit by hand; each becomes theirs (`editedByUser`). */
export type PageProfileEdit = {
  contact?: string
  instructions?: string[]
  sells?: string
  voice?: string
}

/** The model call, injected so this package stays free of the AI package. */
export type PageProfileSummariser = (
  sources: PageSources,
) => Promise<PageProfileData>

const edited = (value: string): PageProfileField => ({
  editedByUser: true,
  sources: [],
  value,
})

type StoredProfile = {
  builtAt: Date | null
  factsStatus: PublishDestinationProfileFactsStatus
  status: PublishDestinationProfileStatus
} | null

const rebuildTooSoonException = () => {
  const error = new ChatbotXException(
    "The page was read a moment ago.",
    "pageProfileRebuildTooSoon",
    429,
  )
  error.data = {
    fix: "Wait 10 minutes after the last read, then call rebuildPageProfile again.",
  }
  return error
}

/**
 * A profile that is missing, never built (`builtAt: null`: a row a seller's
 * edit created, its `status` and `factsStatus` are placeholders), older than
 * the refresh interval, or failed.
 */
const needsBuild = (profile: StoredProfile, now: Date): boolean =>
  !profile?.builtAt ||
  now.getTime() - profile.builtAt.getTime() > PAGE_PROFILE_REFRESH_MS ||
  profile.status === "failed"

class PublishDestinationProfileService {
  /**
   * 404 unless the destination is the workspace's, so a destination of another
   * workspace cannot be told apart from one that does not exist. For the
   * callers that act on an id they were given (a read of a missing profile or a
   * rebuild would otherwise answer for any id).
   */
  async assertDestination(ref: PublishDestinationProfileRef): Promise<void> {
    const owned = await publishDestinationRepository.findIdsInWorkspace({
      ids: [ref.publishDestinationId],
      workspaceId: ref.workspaceId,
    })
    if (owned.length === 0) {
      throw notFoundException("Publish destination not found.")
    }
  }

  /**
   * The stored profile (`null` when none). Read-only: it never queues a build
   * (owner decision: the profile is built only when AI is used), so opening a
   * screen or reconnecting a page costs no model call.
   */
  async get(ref: PublishDestinationProfileRef) {
    return await publishDestinationProfileRepository.findByDestination(ref)
  }

  /** The stored profile of each destination, in the order asked (`null` for one with no row), read in one query. */
  async getMany(input: {
    publishDestinationIds: string[]
    workspaceId: string
  }) {
    const rows =
      await publishDestinationProfileRepository.findByDestinations(input)
    const byDestination = new Map(
      rows.map((row) => [row.publishDestinationId, row]),
    )
    return input.publishDestinationIds.map(
      (id) => byDestination.get(id) ?? null,
    )
  }

  /**
   * For an AI use (an action, a series run, plan drafts) that feeds the profile into a prompt: returns the
   * stored profile (never waits for a build) and, when it is missing, failed
   * or stale, asks for one build behind the job's own dedupe, so the next
   * action finds it. The one place a non-rebuild path requests a build.
   */
  async getForAiAction(
    ref: PublishDestinationProfileRef,
    now: Date = new Date(),
  ) {
    const profile = await this.get(ref)
    if (needsBuild(profile, now)) {
      await this.requestBuild(ref)
    }
    return profile
  }

  /**
   * Asks the `postStudio` worker to build the profile: one job per
   * destination (see `pageProfileJobId`). Best effort and never throws, so a
   * Redis outage cannot fail a connect or a read. `force` also replaces an
   * earlier failed build (a reconnect may have fixed what failed); `delayMs`
   * lets the caller's transaction commit first.
   */
  async requestBuild(
    ref: PublishDestinationProfileRef,
    options: { delayMs?: number; force?: boolean } = {},
  ): Promise<void> {
    try {
      await enqueueBuildPageProfile({ ...ref, ...options })
    } catch (err) {
      logger.warn(
        { err: toLogSafeError(err), ...ref },
        "page profile: failed to enqueue a build",
      )
    }
  }

  /**
   * The seller asked for a new build. A failed earlier build no longer blocks
   * it; one already waiting or running does (it is the rebuild). Refused (429
   * `pageProfileRebuildTooSoon`) while the profile was built less than
   * `PAGE_PROFILE_REBUILD_COOLDOWN_MS` ago: a finished job frees its id, so
   * without it every press would be a new paid call. Throws when the queue is
   * down: the seller must know nothing was queued.
   */
  async rebuild(
    ref: PublishDestinationProfileRef,
    now: Date = new Date(),
  ): Promise<void> {
    const profile = await this.get(ref)
    if (
      profile?.builtAt &&
      now.getTime() - profile.builtAt.getTime() <
        PAGE_PROFILE_REBUILD_COOLDOWN_MS
    ) {
      throw rebuildTooSoonException()
    }
    await enqueueBuildPageProfile({ ...ref, force: true })
  }

  /**
   * A build that cannot finish. A destination that no longer exists is left
   * alone. A profile that was built once keeps its
   * `ready`/`thin` content (a failed refresh must not hide it); a destination
   * with none gets `failed`. Edited fields are never touched: the data is
   * written back as read, against the version read.
   */
  async markBuildFailed(ref: PublishDestinationProfileRef): Promise<void> {
    try {
      await this.writeFailed(ref)
    } finally {
      // Every settled failure, written or not: a screen waiting for the
      // build stops and says so.
      await emitPageProfileChanged({
        destinationId: ref.publishDestinationId,
        status: "failed",
        workspaceId: ref.workspaceId,
      })
    }
  }

  private async writeFailed(ref: PublishDestinationProfileRef): Promise<void> {
    for (
      let attempt = 0;
      attempt < PAGE_PROFILE_MAX_WRITE_ATTEMPTS;
      attempt++
    ) {
      const current = await this.get(ref)
      // Built once, or already failed: nothing to write (no version bump).
      if (current?.builtAt || current?.status === "failed") {
        return
      }
      const written = await publishDestinationProfileRepository.upsert({
        ...ref,
        builtAt: null,
        data: current?.data ?? EMPTY_PAGE_PROFILE_DATA,
        expectedVersion: current?.version ?? 0,
        factsStatus: current?.factsStatus ?? "unsupported",
        status: "failed",
      })
      if (written) {
        return
      }
      // No row and the insert was refused: the destination is not the
      // workspace's (gone), so there is nothing to mark.
      if (!(current || (await this.get(ref)))) {
        return
      }
    }
    throw conflictException(
      "The page profile changed while its failure was recorded.",
      PAGE_PROFILE_WRITE_CONFLICT_CODE,
    )
  }

  /** A manual edit. Read again and written again when a rebuild got in first. */
  async update(ref: PublishDestinationProfileRef, edit: PageProfileEdit) {
    const patch = {
      ...(edit.sells === undefined ? {} : { sells: edited(edit.sells) }),
      ...(edit.voice === undefined ? {} : { voice: edited(edit.voice) }),
      ...(edit.contact === undefined ? {} : { contact: edited(edit.contact) }),
    }
    for (
      let attempt = 0;
      attempt < PAGE_PROFILE_MAX_WRITE_ATTEMPTS;
      attempt++
    ) {
      const current = await this.get(ref)
      if (!current) {
        // Not built yet: the edit creates the row (empty, `thin`, no facts read)
        // and a later build fills the rest around the edited fields. A refused
        // create on a destination that is not the workspace's is a not-found.
        // `builtAt: null` means never built: `status` and `factsStatus` here are
        // placeholders, consumers must read `builtAt === null` as "not built yet".
        const created = await publishDestinationProfileRepository.upsert({
          ...ref,
          builtAt: null,
          data: { ...EMPTY_PAGE_PROFILE_DATA, ...patch },
          expectedVersion: 0,
          factsStatus: "unsupported",
          status: "thin",
        })
        if (!(created || (await this.get(ref)))) {
          throw notFoundException("Publish destination not found.")
        }
        // The insert keeps no instructions; they follow on the next pass.
        if (created && !edit.instructions) {
          return await this.get(ref)
        }
        continue
      }
      const written = await publishDestinationProfileRepository.updateFields({
        ...ref,
        expectedVersion: current.version,
        instructions: edit.instructions,
        patch,
      })
      if (written) {
        return await this.get(ref)
      }
    }
    throw conflictException(
      "The page profile changed while it was saved. Try again.",
      PAGE_PROFILE_WRITE_CONFLICT_CODE,
    )
  }

  /**
   * Called by the worker. Collects the sources, summarises them (unless the
   * page is thin: then the model is not called) and writes the result against
   * the version read at the start, so a field the seller edited meanwhile is
   * kept: when the write is refused the profile is read again, merged again and
   * written again, at most {@link PAGE_PROFILE_MAX_WRITE_ATTEMPTS} times.
   */
  async build(
    ref: PublishDestinationProfileRef,
    deps: { ops: PageFactsOps; summarise: PageProfileSummariser },
    now: Date = new Date(),
  ): Promise<PublishDestinationProfileStatus> {
    let current = await this.get(ref)
    const sources = await collectPageSources(ref, deps.ops)
    const thin = isThinPageSources(sources)
    const built = thin ? null : await deps.summarise(sources)
    const status = thin ? "thin" : "ready"

    for (
      let attempt = 0;
      attempt < PAGE_PROFILE_MAX_WRITE_ATTEMPTS;
      attempt++
    ) {
      const written = await publishDestinationProfileRepository.upsert({
        ...ref,
        builtAt: now,
        data: built
          ? mergePageProfile(current?.data ?? null, built)
          : (current?.data ?? EMPTY_PAGE_PROFILE_DATA),
        expectedVersion: current?.version ?? 0,
        factsStatus: sources.factsStatus,
        status,
      })
      if (written) {
        await emitPageProfileChanged({
          destinationId: ref.publishDestinationId,
          status,
          workspaceId: ref.workspaceId,
        })
        return status
      }
      current = await this.get(ref)
    }
    throw conflictException(
      "The page profile changed while it was built.",
      PAGE_PROFILE_WRITE_CONFLICT_CODE,
    )
  }
}

export const publishDestinationProfileService =
  new PublishDestinationProfileService()
