import { createId } from "@chatbotx.io/utils"
import { and, type DatabaseClient, db, eq, inArray, sql } from "../../client"
import {
  type PageProfileData,
  PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTION_LENGTH,
  PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTIONS,
  type PublishDestinationProfileFactsStatus,
  type PublishDestinationProfileStatus,
} from "../../partials/publish-destination-profile"
import {
  publishDestinationModel,
  publishDestinationProfileModel,
} from "../../schema"
import type { PublishDestinationProfileModel } from "../../types"

export type PublishDestinationProfileRef = {
  workspaceId: string
  publishDestinationId: string
}

/**
 * The version the caller read. An absent row is version 0, so the first write
 * of a profile states `expectedVersion: 0` and two simultaneous creators cannot
 * both succeed (the unique key lets only one insert through).
 */
type ExpectedVersion = { expectedVersion: number }

export type UpsertPublishDestinationProfileInput =
  PublishDestinationProfileRef &
    ExpectedVersion & {
      data: PageProfileData
      status: PublishDestinationProfileStatus
      factsStatus: PublishDestinationProfileFactsStatus
      builtAt: Date | null
    }

export type UpdatePublishDestinationProfileFieldsInput =
  PublishDestinationProfileRef &
    ExpectedVersion & {
      /** Top-level keys of `data` to replace; the other keys are kept. */
      patch: Partial<PageProfileData>
      /** The whole list when given; left alone when omitted. */
      instructions?: string[]
    }

const destinationWhere = (input: PublishDestinationProfileRef) =>
  and(
    eq(publishDestinationProfileModel.workspaceId, input.workspaceId),
    eq(
      publishDestinationProfileModel.publishDestinationId,
      input.publishDestinationId,
    ),
  )

const assertValidInstructions = (instructions: string[]) => {
  if (
    instructions.length > PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTIONS ||
    instructions.some(
      (line) =>
        line.length > PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTION_LENGTH,
    )
  ) {
    throw new Error(
      `A profile holds at most ${PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTIONS} instructions of ${PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTION_LENGTH} characters`,
    )
  }
}

export const publishDestinationProfileRepository = {
  async findByDestination(
    input: PublishDestinationProfileRef,
    tx: DatabaseClient = db,
  ): Promise<PublishDestinationProfileModel | null> {
    const [row] = await tx
      .select()
      .from(publishDestinationProfileModel)
      .where(destinationWhere(input))
      .limit(1)

    return row ?? null
  },

  /** The stored profiles of these destinations in ONE query; a destination with none has no row in the answer. */
  async findByDestinations(
    input: { publishDestinationIds: string[]; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<PublishDestinationProfileModel[]> {
    if (input.publishDestinationIds.length === 0) {
      return []
    }
    return await tx
      .select()
      .from(publishDestinationProfileModel)
      .where(
        and(
          eq(publishDestinationProfileModel.workspaceId, input.workspaceId),
          inArray(
            publishDestinationProfileModel.publishDestinationId,
            input.publishDestinationIds,
          ),
        ),
      )
  },

  /**
   * Writes the built profile (`data`, `status`, `factsStatus`, `builtAt`; the
   * owner's `instructions` are never touched) as ONE conditional statement.
   * `true` when it wrote: `expectedVersion` 0 created the row, or the row was at
   * `expectedVersion` and is now one higher. `false` when the row is at another
   * version (or, for 0, already exists): nothing was written, the caller re-reads
   * and merges.
   */
  async upsert(
    input: UpsertPublishDestinationProfileInput,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const { data, status, factsStatus, builtAt } = input
    const rows =
      input.expectedVersion === 0
        ? await tx
            .insert(publishDestinationProfileModel)
            // Selected from the destination filtered by BOTH ids, so a
            // destination of another workspace inserts nothing (the unique key
            // would otherwise lock its real owner out of its own profile).
            .select(
              tx
                .select({
                  id: sql<string>`${createId()}::bigint`.as("id"),
                  workspaceId: publishDestinationModel.workspaceId,
                  publishDestinationId: publishDestinationModel.id,
                  data: sql<PageProfileData>`${JSON.stringify(data)}::jsonb`.as(
                    "data",
                  ),
                  instructions: sql<string[]>`ARRAY[]::text[]`.as(
                    "instructions",
                  ),
                  status:
                    sql<PublishDestinationProfileStatus>`${status}::"publishDestinationProfileStatus"`.as(
                      "status",
                    ),
                  factsStatus:
                    sql<PublishDestinationProfileFactsStatus>`${factsStatus}::"publishDestinationProfileFactsStatus"`.as(
                      "factsStatus",
                    ),
                  builtAt: sql<Date | null>`${builtAt}::timestamptz`.as(
                    "builtAt",
                  ),
                  version: sql<number>`1`.as("version"),
                  createdAt: sql<Date>`now()`.as("createdAt"),
                  updatedAt: sql<Date>`now()`.as("updatedAt"),
                })
                .from(publishDestinationModel)
                .where(
                  and(
                    eq(publishDestinationModel.id, input.publishDestinationId),
                    eq(publishDestinationModel.workspaceId, input.workspaceId),
                  ),
                ),
            )
            .onConflictDoNothing({
              target: publishDestinationProfileModel.publishDestinationId,
            })
            .returning({ id: publishDestinationProfileModel.id })
        : await tx
            .update(publishDestinationProfileModel)
            .set({
              data,
              status,
              factsStatus,
              builtAt,
              version: sql`${publishDestinationProfileModel.version} + 1`,
            })
            .where(
              and(
                destinationWhere(input),
                eq(
                  publishDestinationProfileModel.version,
                  input.expectedVersion,
                ),
              ),
            )
            .returning({ id: publishDestinationProfileModel.id })

    return rows.length > 0
  },

  /**
   * A manual edit: replaces the top-level keys in `patch` and, when given, the
   * instructions list, as ONE conditional statement. `false` when the row is
   * absent or at another version; nothing is written.
   */
  async updateFields(
    input: UpdatePublishDestinationProfileFieldsInput,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    if (input.instructions) {
      assertValidInstructions(input.instructions)
    }
    const rows = await tx
      .update(publishDestinationProfileModel)
      .set({
        data: sql`${publishDestinationProfileModel.data} || ${JSON.stringify(input.patch)}::jsonb`,
        ...(input.instructions ? { instructions: input.instructions } : {}),
        version: sql`${publishDestinationProfileModel.version} + 1`,
      })
      .where(
        and(
          destinationWhere(input),
          eq(publishDestinationProfileModel.version, input.expectedVersion),
        ),
      )
      .returning({ id: publishDestinationProfileModel.id })

    return rows.length > 0
  },
}
