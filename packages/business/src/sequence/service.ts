import { sequenceAnalyticsService } from "@chatbotx.io/analytics"
import type { SequenceStepEventType } from "@chatbotx.io/analytics/schemas"
import {
  and,
  type DatabaseClient,
  db,
  eq,
  findOrFail,
  inArray,
  isUniqueViolationError,
} from "@chatbotx.io/database/client"
import {
  type SequenceListInput,
  sequenceRepository,
} from "@chatbotx.io/database/repositories"
import { sequenceModel, sequenceStepModel } from "@chatbotx.io/database/schema"
import type {
  SequenceModel,
  SequenceStepModel,
} from "@chatbotx.io/database/types"
import { getPaginationWithDefaults } from "@chatbotx.io/database/utils"
import { createId } from "@chatbotx.io/utils"
import { BaseService } from "../base.service"
import {
  mapStatsContactRow,
  type StatsContactRow,
} from "../contact-inbox/map-stats-contact-row"
import { contactInboxService } from "../contact-inbox/service"
import { notFoundException, validationException } from "../errors"
import { folderService } from "../folder/service"
import { type IdLabel, selectLabelsByIds } from "../select-labels-by-ids"
import {
  assertResourceEditable,
  withDeleteGuard,
} from "../template/installed-resource.service"
import { withTemplateLockedTransaction } from "../template/template-resource-locks"
import {
  handleStepCreationImpact,
  handleStepUpdateImpact,
  recalculateAllContactsInSequence,
} from "./contact-schedule"
import {
  buildCreateData,
  buildUpdateData,
  type SequenceStepPayloadInput,
} from "./step-payload"

/** A sequence's steps are its template-locked content. */
const assertStepsEditable = (props: {
  workspaceId: string
  sequenceId: string
  /** The flow a step write points at, locked together with the sequence. */
  flowId?: string | null
  tx: DatabaseClient
}) =>
  assertResourceEditable({
    workspaceId: props.workspaceId,
    resourceKind: "sequence",
    resourceIds: [props.sequenceId],
    changedKeys: ["steps"],
    referencedParents: props.flowId
      ? [{ kind: "flow", resourceId: props.flowId }]
      : [],
    tx: props.tx,
  })

/**
 * Check if we need to recalculate contact schedules when UPDATING a step.
 *
 * RECALCULATE when these fields change:
 * delayDays/delayMinutes/delayUnit: Changes step timing
 * isActive: Step becomes available/unavailable → contacts skip or process
 * order: Step position changes → affects timeline
 *
 * NO RECALCULATE when these fields change:
 * flowId: Only changes message content, does not affect schedule
 * sendTimeStart/sendTimeEnd: Only affects worker dispatch time
 * sendDays: Only affects worker dispatch days
 * anytime: Only affects worker dispatch logic
 * specificDateTime: Handled within recalculation logic
 */
function shouldRecalculateOnUpdate(
  parsedInput: SequenceStepPayloadInput,
  previousOrder: number,
): boolean {
  const { delayDays, delayMinutes, delayUnit, isActive, order } = parsedInput

  return (
    delayDays !== undefined ||
    delayMinutes !== undefined ||
    delayUnit !== undefined ||
    isActive !== undefined ||
    order !== previousOrder
  )
}

class SequenceService extends BaseService {
  /**
   * SQL-paginated sequence list with step counts — shared by the public API
   * (`GET /v1/sequences`) and the builder's sequences page.
   */
  async list(input: SequenceListInput) {
    const pagination = getPaginationWithDefaults(input)

    const [data, total] = await Promise.all([
      sequenceRepository.listWithCounts(input),
      sequenceRepository.count(input),
    ])

    return { data, pageCount: Math.ceil(total / pagination.limit) }
  }

  /** A folder id must be a sequence folder of this workspace (null/absent = root). */
  private async assertSequenceFolder(
    workspaceId: string,
    folderId: string | null | undefined,
  ): Promise<void> {
    if (!folderId) {
      return
    }
    await folderService.ensureExists({
      id: folderId,
      workspaceId,
      folderType: "sequence",
    })
  }

  async create(input: {
    workspaceId: string
    name: string
    folderId?: string | null
  }): Promise<{ sequenceId: string }> {
    const sequenceId = createId()
    await this.assertSequenceFolder(input.workspaceId, input.folderId)

    try {
      await db.insert(sequenceModel).values({
        id: sequenceId,
        workspaceId: input.workspaceId,
        name: input.name,
        folderId: input.folderId || null,
      })
    } catch (error) {
      if (isUniqueViolationError(error)) {
        throw validationException("name", "Name is already taken.")
      }
      throw error
    }

    await this.audit("create", `created a new sequence (#${sequenceId})`)

    return { sequenceId }
  }

  /**
   * Partial update of a sequence's name/active/folderId. No-ops when
   * nothing changed. A duplicate `name` raises `validationException("name",
   * ...)` — the action maps that to a form-level `returnValidationErrors`
   * response, mirroring `create`'s handling of the same unique constraint.
   */
  async update(
    ctx: { workspaceId: string; id: string },
    data: { name?: string; active?: boolean; folderId?: string | null },
  ): Promise<void> {
    let result: {
      sequence: SequenceModel
      changedEntries: [string, unknown][]
      updated: { id: string }[]
    }
    try {
      // The sequence is locked before the stored row is read, so the diff that
      // decides the guard is computed under the lock.
      result = await withTemplateLockedTransaction(
        async (tx) => {
          const sequence = await findOrFail({
            client: tx,
            table: sequenceModel,
            where: { id: ctx.id, workspaceId: ctx.workspaceId },
            message: "Sequence not found",
          })

          if (
            data.folderId !== undefined &&
            data.folderId !== sequence.folderId
          ) {
            await this.assertSequenceFolder(ctx.workspaceId, data.folderId)
          }

          const entries = Object.entries(data).filter(
            ([key, value]) => sequence[key as keyof typeof data] !== value,
          )
          if (entries.length === 0) {
            return { sequence, changedEntries: entries, updated: [] }
          }

          // Only the name is the template's; switching a sequence on or off
          // and moving it between folders stay the installer's.
          await assertResourceEditable({
            workspaceId: ctx.workspaceId,
            resourceKind: "sequence",
            resourceIds: [ctx.id],
            changedKeys: entries.map(([key]) => key),
            tx,
          })
          const updated = await tx
            .update(sequenceModel)
            .set(data)
            .where(
              and(
                eq(sequenceModel.id, ctx.id),
                eq(sequenceModel.workspaceId, ctx.workspaceId),
              ),
            )
            .returning({ id: sequenceModel.id })
          return { sequence, changedEntries: entries, updated }
        },
        {
          workspaceId: ctx.workspaceId,
          initialKeys: [{ kind: "sequence", resourceId: ctx.id }],
        },
      )
    } catch (error) {
      if (isUniqueViolationError(error)) {
        throw validationException("name", "Name is already taken.")
      }
      throw error
    }

    const { sequence, changedEntries, updated } = result
    if (changedEntries.length === 0 || updated.length === 0) {
      return
    }

    const changedKeys = changedEntries.map(([key]) => key)
    let detail = `updated a sequence (#${sequence.id})`
    if (changedKeys.length === 1 && changedKeys[0] === "active") {
      detail = data.active
        ? `enabled a sequence (#${sequence.id})`
        : `disabled a sequence (#${sequence.id})`
    }

    await this.audit("update", detail)
  }

  async delete(input: { workspaceId: string; id: string }): Promise<void> {
    const sequence = await findOrFail({
      table: sequenceModel,
      where: {
        id: input.id,
        workspaceId: input.workspaceId,
      },
      message: "Sequence not found",
    })
    await withDeleteGuard(
      {
        workspaceId: input.workspaceId,
        targets: [{ resourceKind: "sequence", resourceIds: [input.id] }],
      },
      (tx) =>
        this.deleteInTx(tx, {
          workspaceId: input.workspaceId,
          ids: [input.id],
        }),
    )

    await this.audit("delete", `deleted a sequence (#${sequence.id})`)
  }

  /**
   * The delete core (row write only), shared with the template uninstall so
   * there is one implementation. Returns the ids actually deleted.
   */
  async deleteInTx(
    tx: DatabaseClient,
    input: { workspaceId: string; ids: string[] },
  ): Promise<string[]> {
    const rows = await tx
      .delete(sequenceModel)
      .where(
        and(
          eq(sequenceModel.workspaceId, input.workspaceId),
          inArray(sequenceModel.id, input.ids),
        ),
      )
      .returning({ id: sequenceModel.id })
    return rows.map((row) => String(row.id))
  }

  async assertOwned(input: {
    workspaceId: string
    sequenceId: string
  }): Promise<SequenceModel> {
    return await findOrFail({
      table: sequenceModel,
      where: {
        id: input.sequenceId,
        workspaceId: input.workspaceId,
      },
      message: "Sequence not found",
    })
  }

  /**
   * One page of a sequence step's recipients for a given delivery event,
   * with contact display fields attached — shared by callers of the
   * "list sequence step contacts" route so the orchestration (analytics
   * lookup → contact-inbox fetch → row shape) lives in one place instead of
   * being copy-pasted per handler.
   *
   * Unlike `broadcastService.listContactsPage` there is no up-front
   * existence/ownership assertion, because every read below is already
   * workspace-scoped in SQL (`sequenceStatsRepository.getContacts` filters on
   * `workspaceId`, and `contactInboxService.findManyByIds` requires one). A
   * foreign or non-existent `sequenceId` therefore yields an empty page
   * rather than another workspace's rows — it just does not 404.
   *
   * `total` is repository-computed over the same filter as the page
   * (`sequenceStatsRepository.getContacts`), matching
   * `broadcastService.listContactsPage` — no caller-supplied `total`, no
   * fallback to a different aggregate.
   *
   * @remarks Behavior change from the pre-refactor per-handler
   * implementation: a contact-inbox row with no conversation used to be
   * dropped entirely (`if (!conversationId) return []`). This method keeps
   * the row and reports `conversationId: ""` instead, matching how
   * `broadcastService.listContactsPage` has always handled the same case.
   * `data.length` can no longer silently fall short of `total` for this
   * reason. The dialog UI already guards on truthiness
   * (`stats-contacts-dialog.tsx`), so an empty `conversationId` renders as
   * plain text rather than a broken inbox link — but the contact becomes
   * selectable/taggable where it previously was not shown at all.
   */
  async listStepContactsPage(input: {
    workspaceId: string
    sequenceId: string
    stepId: string
    eventType: SequenceStepEventType
    page: number
    perPage: number
    /** Hides the phone/email-valued channel ids of the rows from a caller who may not see them. */
    canViewEmailAndPhone: boolean
  }): Promise<{
    data: (StatsContactRow & { conversationId: string })[]
    total: number
    pageCount: number
  }> {
    const {
      workspaceId,
      sequenceId,
      stepId,
      eventType,
      page,
      perPage,
      canViewEmailAndPhone,
    } = input

    const { contactInboxIds, contactEventMap, total } =
      await sequenceAnalyticsService.getContacts({
        workspaceId,
        sequenceId,
        stepId,
        eventType,
        page,
        perPage,
      })
    const pageCount = Math.ceil(total / perPage)

    if (contactInboxIds.length === 0) {
      return { data: [], total, pageCount }
    }

    const contactInboxes = await contactInboxService.findManyByIds({
      workspaceId,
      ids: contactInboxIds,
    })
    const contactMap = new Map(contactInboxes.map((c) => [c.id, c]))

    const data = contactInboxIds
      .map((contactInboxId) => {
        const row = mapStatsContactRow(
          contactInboxId,
          contactEventMap.get(contactInboxId),
          contactMap.get(contactInboxId),
          canViewEmailAndPhone,
        )
        if (!row) {
          return null
        }
        return {
          ...row,
          conversationId:
            contactMap.get(contactInboxId)?.conversation?.id ?? "",
        }
      })
      .filter(
        (row): row is StatsContactRow & { conversationId: string } =>
          row !== null,
      )

    return { data, total, pageCount }
  }

  async findWithSteps(input: { workspaceId: string; id: string }) {
    const sequence = await sequenceRepository.findWithSteps({
      id: input.id,
      workspaceId: input.workspaceId,
    })

    if (!sequence) {
      throw notFoundException("Sequence not found")
    }

    return {
      ...sequence,
      steps: sequence.sequenceSteps,
    }
  }

  /**
   * A step stores a bare `flowId`; the worker only resolves it inside the
   * step's workspace, so a flow of another workspace (or a deleted one) would
   * be accepted here and only fail when the step is due. Reject it on write.
   */
  private async assertStepFlowInWorkspace(input: {
    workspaceId: string
    flowId: string | null | undefined
  }): Promise<void> {
    if (!input.flowId) {
      return
    }
    const flow = await db.query.flowModel.findFirst({
      where: { id: input.flowId, workspaceId: input.workspaceId },
      columns: { id: true },
    })
    if (!flow) {
      throw notFoundException("Flow not found")
    }
  }

  async createStep(input: {
    workspaceId: string
    sequenceId: string
    data: SequenceStepPayloadInput
  }): Promise<SequenceStepModel> {
    await this.assertStepFlowInWorkspace({
      workspaceId: input.workspaceId,
      flowId: input.data.flowId,
    })
    const createData = buildCreateData(input.data, input.sequenceId, createId())
    const [created] = await withTemplateLockedTransaction(async (tx) => {
      await assertStepsEditable({
        workspaceId: input.workspaceId,
        sequenceId: input.sequenceId,
        flowId: input.data.flowId,
        tx,
      })
      return await tx.insert(sequenceStepModel).values(createData).returning()
    })

    return created
  }

  async updateStep(input: {
    workspaceId: string
    stepId: string
    /** See `deleteStep`'s `sequenceId` — same parent-assertion contract. */
    sequenceId?: string
    data: SequenceStepPayloadInput
  }): Promise<{ previousOrder: number; step: SequenceStepModel }> {
    const step = await db.query.sequenceStepModel.findFirst({
      where: {
        id: input.stepId,
      },
      with: {
        sequence: true,
      },
    })

    if (!step) {
      throw notFoundException("Step not found")
    }

    if (step.sequence.workspaceId !== input.workspaceId) {
      throw notFoundException("Step not found")
    }

    if (input.sequenceId && step.sequenceId !== input.sequenceId) {
      throw notFoundException("Step not found")
    }

    await this.assertStepFlowInWorkspace({
      workspaceId: input.workspaceId,
      flowId: input.data.flowId,
    })

    const updateData = buildUpdateData(input.data)

    const [updated] = await withTemplateLockedTransaction(async (tx) => {
      await assertStepsEditable({
        workspaceId: input.workspaceId,
        sequenceId: step.sequenceId,
        flowId: input.data.flowId,
        tx,
      })
      return await tx
        .update(sequenceStepModel)
        .set(updateData)
        .where(eq(sequenceStepModel.id, input.stepId))
        .returning()
    })

    return { previousOrder: step.order, step: updated }
  }

  async deleteStep(input: {
    workspaceId: string
    stepId: string
    /**
     * Optional parent-sequence assertion. A caller whose URL names the
     * parent (`DELETE /v1/sequences/{id}/steps/{stepId}`) must pass it, or
     * the `{id}` segment is decorative: the step resolves by `stepId` alone,
     * so a step belonging to a *different* sequence in the same workspace
     * would be deleted while the URL claims otherwise. Omit it only when the
     * caller does not know the parent sequence.
     */
    sequenceId?: string
  }): Promise<void> {
    const step = await db.query.sequenceStepModel.findFirst({
      where: {
        id: input.stepId,
      },
      with: {
        sequence: true,
      },
    })

    if (!step) {
      throw notFoundException("Step not found")
    }

    if (step.sequence.workspaceId !== input.workspaceId) {
      throw notFoundException("Step not found")
    }

    if (input.sequenceId && step.sequenceId !== input.sequenceId) {
      throw notFoundException("Step not found")
    }

    await withTemplateLockedTransaction(async (tx) => {
      await assertStepsEditable({
        workspaceId: input.workspaceId,
        sequenceId: step.sequenceId,
        tx,
      })
      await tx
        .delete(sequenceStepModel)
        .where(eq(sequenceStepModel.id, input.stepId))
    })

    await recalculateAllContactsInSequence(step.sequenceId, input.workspaceId)
  }

  /**
   * Creates or updates a sequence step and recalculates contact schedules
   * when the change actually affects timing (see `shouldRecalculateOnUpdate`).
   */
  async upsertStep(input: {
    workspaceId: string
    sequenceId: string
    stepId?: string
    data: SequenceStepPayloadInput
  }): Promise<{ stepId: string }> {
    if (input.stepId) {
      // Pin the step to the sequence the caller named, so an update routed
      // through `/v1/sequences/{id}/steps` cannot edit a step belonging to a
      // different sequence in the same workspace.
      const { previousOrder, step } = await this.updateStep({
        workspaceId: input.workspaceId,
        stepId: input.stepId,
        sequenceId: input.sequenceId,
        data: input.data,
      })

      if (shouldRecalculateOnUpdate(input.data, previousOrder)) {
        await handleStepUpdateImpact(
          input.sequenceId,
          input.workspaceId,
          input.stepId,
          input.data.order,
        )
      }

      return { stepId: step.id }
    }

    const step = await this.createStep({
      workspaceId: input.workspaceId,
      sequenceId: input.sequenceId,
      data: input.data,
    })

    await handleStepCreationImpact(
      input.sequenceId,
      input.workspaceId,
      input.data.order,
    )

    return { stepId: step.id }
  }

  /** Existing rows only — `id`s absent from the result no longer exist. */
  async listLabelsByIds(input: {
    workspaceId: string
    ids: string[]
    tx?: DatabaseClient
  }): Promise<IdLabel[]> {
    return await selectLabelsByIds(sequenceModel, input)
  }
}

export const sequenceService = new SequenceService()
