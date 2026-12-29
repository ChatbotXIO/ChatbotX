import { isUniqueViolationError } from "@chatbotx.io/database/client"
import { adsSavedViewRepository } from "@chatbotx.io/database/repositories/ads-saved-view"
import type { AdsSavedViewModel } from "@chatbotx.io/database/types"
import {
  type CampaignTreeColumn,
  campaignTreeColumns,
} from "../ads-campaign-tree/schema"
import { adsSavedViewException } from "./errors"
import {
  type ListSavedViewsInput,
  type SavedView,
  type SavedViewConfig,
  type SavedViewConfigPart,
  type SaveViewInput,
  savedViewConfigSchema,
} from "./schema"

const isKnownColumn = (value: unknown): value is CampaignTreeColumn =>
  campaignTreeColumns.safeParse(value).success

const NAME_CONSTRAINT = "AdsSavedView_workspaceId_scope_name_key"

/**
 * Who is asking. `userId` is the signed-in member (null for an API token, which
 * has no person); `canManageAds` is the member's `ads` permission, or a full
 * token. The caller derives both from its auth, never from input.
 */
export type SavedViewActor = { userId: string | null; canManageAds: boolean }

type ReadConfig = {
  config: SavedViewConfig
  ignored: SavedViewConfigPart[]
}

/**
 * A stored config read part by part: a part that no longer parses (a value
 * we dropped, a shape of an older version) falls back to its default and is
 * named, so the view still opens. Unknown extra keys are ignored silently.
 */
function readConfig(storedConfig: unknown): ReadConfig {
  // The column is jsonb: a value that is not an object (an old or hand-written row) reads as an empty config.
  const stored: Record<string, unknown> =
    typeof storedConfig === "object" &&
    storedConfig !== null &&
    !Array.isArray(storedConfig)
      ? (storedConfig as Record<string, unknown>)
      : {}
  const ignored: SavedViewConfigPart[] = []
  const entries = Object.entries(savedViewConfigSchema.shape).map(
    ([part, schema]) => {
      const raw = stored[part]
      if (raw === undefined) {
        return [part, schema.safeParse(undefined).data] as const
      }
      const parsed = schema.safeParse(raw)
      if (parsed.success) {
        return [part, parsed.data] as const
      }
      if (part === "columns" && Array.isArray(raw)) {
        // Keep the columns still known; only the ones we dropped are lost.
        ignored.push("columns")
        const known = [...new Set(raw.filter(isKnownColumn))]
        return [part, known.length > 0 ? known : undefined] as const
      }
      ignored.push(part as SavedViewConfigPart)
      return [part, schema.safeParse(undefined).data] as const
    },
  )
  // Each part is valid by itself, so the whole is too.
  return {
    config: savedViewConfigSchema.parse(Object.fromEntries(entries)),
    ignored,
  }
}

/** The form that is stored: defaults filled in, a column listed once. */
const canonicalConfig = (config: SavedViewConfig): SavedViewConfig => ({
  ...config,
  columns: config.columns ? [...new Set(config.columns)] : undefined,
})

const canEdit = (row: AdsSavedViewModel, actor: SavedViewActor): boolean =>
  row.ownerUserId === null
    ? actor.canManageAds
    : row.ownerUserId === actor.userId

function toView(row: AdsSavedViewModel, actor: SavedViewActor): SavedView {
  const { config, ignored } = readConfig(row.config)
  return {
    id: row.id,
    name: row.name,
    visibility: row.ownerUserId === null ? "shared" : "personal",
    config,
    ignored,
    canEdit: canEdit(row, actor),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** A shared view needs the `ads` permission, a personal one a member. */
function assertMayHave(
  visibility: SavedView["visibility"],
  actor: SavedViewActor,
): void {
  if (visibility === "personal" && actor.userId === null) {
    throw adsSavedViewException("personalNeedsMember")
  }
  if (visibility === "shared" && !actor.canManageAds) {
    throw adsSavedViewException("manageRequired")
  }
}

const ownerOf = (
  visibility: SavedView["visibility"],
  actor: SavedViewActor,
): string | null => (visibility === "personal" ? actor.userId : null)

/** Maps a duplicate name to `nameTaken`; rethrows anything else. */
const rethrowNameTaken = (error: unknown): never => {
  if (isUniqueViolationError(error, NAME_CONSTRAINT)) {
    throw adsSavedViewException("nameTaken")
  }
  throw error
}

/**
 * Saved views of the Campaigns tab. A shared view belongs to the workspace and
 * is managed by members who manage ads; a personal one only to its owner, who
 * only needs to read Ads. Another member's personal view is never visible, so
 * asking for it is "not found", not "forbidden".
 */
class AdsSavedViewService {
  async list(
    input: ListSavedViewsInput & { workspaceId: string },
    actor: SavedViewActor,
  ): Promise<{
    data: SavedView[]
    total: number
    page: number
    perPage: number
  }> {
    const { rows, total } = await adsSavedViewRepository.list({
      workspaceId: input.workspaceId,
      viewerUserId: actor.userId,
      limit: input.perPage,
      offset: (input.page - 1) * input.perPage,
    })
    return {
      data: rows.map((row) => toView(row, actor)),
      total,
      page: input.page,
      perPage: input.perPage,
    }
  }

  /**
   * Creates a view, or changes `input.id`: only the parts given are written (a
   * rename never rewrites the config), and `expectedUpdatedAt` refuses a change
   * made from a stale read.
   */
  async save(
    input: SaveViewInput & { workspaceId: string },
    actor: SavedViewActor,
  ): Promise<SavedView> {
    const { workspaceId, id, name, visibility, config } = input
    const canonical = config && canonicalConfig(config)
    try {
      if (id === undefined) {
        if (!(name && visibility && canonical)) {
          throw adsSavedViewException("incomplete")
        }
        assertMayHave(visibility, actor)
        return toView(
          await adsSavedViewRepository.insert({
            workspaceId,
            ownerUserId: ownerOf(visibility, actor),
            name,
            config: canonical,
          }),
          actor,
        )
      }
      if (!(name || visibility || canonical)) {
        throw adsSavedViewException("incomplete")
      }
      const existing = await adsSavedViewRepository.findVisible({
        workspaceId,
        viewerUserId: actor.userId,
        id,
      })
      if (!existing) {
        throw adsSavedViewException("notFound")
      }
      if (!canEdit(existing, actor)) {
        throw adsSavedViewException("manageRequired")
      }
      const target =
        visibility ?? (existing.ownerUserId === null ? "shared" : "personal")
      assertMayHave(target, actor)
      const updated = await adsSavedViewRepository.update({
        workspaceId,
        id,
        currentOwnerUserId: existing.ownerUserId,
        expectedUpdatedAt:
          input.expectedUpdatedAt === undefined
            ? undefined
            : new Date(input.expectedUpdatedAt),
        ownerUserId: ownerOf(target, actor),
        name,
        config: canonical,
      })
      if (!updated) {
        // Gone, moved, or (with a revision) changed: the revision says which.
        const now = await adsSavedViewRepository.findVisible({
          workspaceId,
          viewerUserId: actor.userId,
          id,
        })
        throw adsSavedViewException(
          now && input.expectedUpdatedAt !== undefined ? "changed" : "notFound",
        )
      }
      return toView(updated, actor)
    } catch (error) {
      return rethrowNameTaken(error)
    }
  }

  async delete(
    input: { workspaceId: string; id: string },
    actor: SavedViewActor,
  ): Promise<void> {
    const existing = await adsSavedViewRepository.findVisible({
      workspaceId: input.workspaceId,
      viewerUserId: actor.userId,
      id: input.id,
    })
    if (!existing) {
      throw adsSavedViewException("notFound")
    }
    if (!canEdit(existing, actor)) {
      throw adsSavedViewException("manageRequired")
    }
    const deleted = await adsSavedViewRepository.delete({
      workspaceId: input.workspaceId,
      id: input.id,
      ownerUserId: existing.ownerUserId,
    })
    if (!deleted) {
      throw adsSavedViewException("notFound")
    }
  }
}

export const adsSavedViewService = new AdsSavedViewService()
