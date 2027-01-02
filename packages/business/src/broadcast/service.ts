import { broadcastAnalyticsService } from "@chatbotx.io/analytics"
import type { BroadcastEventType } from "@chatbotx.io/analytics/schemas"
import {
  and,
  asc,
  countQueryCapped,
  type DatabaseClient,
  db,
  desc,
  eq,
  exists,
  findOrFail,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from "@chatbotx.io/database/client"
import {
  BROADCAST_DISPATCH_WINDOW_MS,
  type BroadcastScheduleType,
  type BroadcastSendLimit,
  type BroadcastStatus,
  type BroadcastStatusReason,
  type BroadcastSubaction,
  type BroadcastTerminalStatus,
  broadcastScheduleTypes,
  broadcastSendableStatuses,
  broadcastSendsFlow,
  broadcastSendsTemplate,
  broadcastStatuses,
  type ChannelType,
  type CountMode,
  channelTypes,
  clampAudienceCountToRange,
  clampCappedAudienceCount,
  contactFilterFields,
  findBroadcastChannelCapability,
  hasDuplicateBroadcastTarget,
  hasFlowAndTemplate,
  inboxStatuses,
  isAudienceRangeOrdered,
  isRecurringTemplate,
  isTargetsFlowSendWithoutFlow,
  isTargetsTemplateSendWithoutTemplate,
  isTemplateSendWithoutPage,
  normalizeBroadcastSendLimit,
  requiresRecentInteractionWindow,
  resolveActivationSendRate,
  resolveAudiencePageWindow,
  resolveBroadcastTargetInboxIds,
  resolveBroadcastTargetMode,
  resolveBroadcastTemplateSend,
  resolveSubmittedSendRatePatch,
  type TemplateResourceKind,
  usesBroadcastTargets,
  withBroadcastTargets,
} from "@chatbotx.io/database/partials"
import {
  buildContactInboxContactFilterSQL,
  type ContactFilterCriteriaInput,
  contactFilterUsesField,
  contactInboxHasDmSQL,
  contactInboxInteractedWithin24hSQL,
  pruneEmailPhoneFilterConditions,
  usesRestrictedFields,
} from "@chatbotx.io/database/queries"
import {
  type BroadcastListInput,
  broadcastRecurrenceRepository,
  broadcastRepository,
  contactRepository,
  hasBroadcastRecipients,
  purgeBroadcastCaptures,
  purgeBroadcastRecipients,
} from "@chatbotx.io/database/repositories"
import { contactInfoCaptureRepository } from "@chatbotx.io/database/repositories/contact-info-capture"
import {
  broadcastModel,
  broadcastTargetModel,
  contactInboxModel,
  contactModel,
  contactsOnBroadcastsModel,
  conversationModel,
  integrationMessengerModel,
  integrationWhatsappModel,
  messengerMessageTemplateModel,
  whatsappMessageTemplateModel,
} from "@chatbotx.io/database/schema"
import { runWithStatementTimeout } from "@chatbotx.io/database/statement-timeout"
import type {
  BroadcastModel,
  BroadcastRecurrenceModel,
  BroadcastTargetModel,
  ConversationModel,
  FlowModel,
  InboxModel,
  IntegrationMessengerModel,
  IntegrationWhatsappModel,
} from "@chatbotx.io/database/types"
import {
  chunkById,
  escapeLikePattern,
  getPaginationWithDefaults,
  likeContains,
} from "@chatbotx.io/database/utils"
import {
  findPaymentRequestMismatches,
  findTemplateStartStep,
  stepTypes,
  type TemplateComponent,
  type WaTemplateParams,
  waTemplateParamsSchema,
} from "@chatbotx.io/flow-config"
import { casStore } from "@chatbotx.io/redis"
import type { ChannelErrorReason } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import type { RecurrenceRule } from "@chatbotx.io/utils/recurrence"
import {
  type BroadcastDraftPurgeRequester,
  broadcastDraftPurgeJobId,
  broadcastPrepareJobId,
  ScheduleJobData,
  scheduleQueue,
} from "@chatbotx.io/worker-config"
import { startOfMinute } from "date-fns"
import type { PgUpdateSetSource } from "drizzle-orm/pg-core"
import { BaseService } from "../base.service"
import { maskContactEmailAndPhone } from "../contact/utils"
import {
  mapStatsContactRow,
  type StatsContactRow,
} from "../contact-inbox/map-stats-contact-row"
import { contactInboxService } from "../contact-inbox/service"
import { type CountOutcome, countByMode } from "../count-mode"
import {
  BroadcastRestrictedFilterException,
  BroadcastValidationException,
  type BroadcastValidationField,
  ChatbotXException,
  notFoundException,
} from "../errors"
import { inboxService } from "../inbox/service"
import { logger } from "../logger"
import { type IdLabel, selectLabelsByIds } from "../select-labels-by-ids"
import { assertReferencable } from "../template/installed-resource.service"
import { contactFilterParentsOf } from "../template/uninstall-references"
import { buildDerivedBroadcastValues, copyBroadcastTargets } from "./derive"
import {
  broadcastPlanPolicyService,
  type RestrictedBroadcastPlanContext,
} from "./plan-policy.service"
import { broadcastRecurrenceService } from "./recurrence.service"
import type {
  BroadcastAudienceInput,
  BroadcastAudiencePreviewRow,
  BroadcastTemplateDetail,
} from "./schema"
import { withBroadcastStateChangeCooldown } from "./state-change-cooldown"
import {
  CLEARED_STATUS_REASON,
  resolveBroadcastStatusReason,
  truncateStatusErrorMessage,
} from "./status-reason"

const DEFAULT_BROADCAST_NAME = "Broadcast"
/** Next runs shown on a repeating broadcast's detail. */
const UPCOMING_RUNS_IN_DETAIL = 3
const DEFAULT_CHUNK_SIZE = 1000
/** How an audience query already joins the DM conversation, if it does. */
type AudienceDmJoin = "inner" | "left"
// One background pass over a draft's leftover recipients: short, so the shared
// schedule-worker slot is released and the job is re-run later instead.
const DRAFT_PURGE_CHUNK_SIZE = 1000
const DRAFT_PURGE_INTER_CHUNK_DELAY_MS = 50
const DRAFT_PURGE_MAX_RUN_DURATION_MS = 30_000
/** `ContactInbox` rows read per scan page when the audience has a contact filter. */
const AUDIENCE_SCAN_PAGE_SIZE = 5000
const OPTION_LIST_LIMIT = 500
const CALENDAR_LIST_LIMIT = 500
const DEFAULT_PREVIEW_PER_PAGE = 20
const MAX_PREVIEW_PER_PAGE = 50

// Separates the page name from the template name in an auto-generated broadcast
// name, e.g. "Acme WhatsApp - order_confirmation".
const BROADCAST_NAME_SEPARATOR = " - "
// Separates the per-page segments of a multi-page broadcast name.
const BROADCAST_NAME_TARGET_SEPARATOR = " / "
const BROADCAST_NAME_MAX_LENGTH = 255
const APPROVED_TEMPLATE_STATUS = "APPROVED"

// A clone is named `"<base> (Copy N)"`. The label is the literal text between
// the base name and the copy number; the suffix regex strips an existing copy
// tag so a clone of a clone keeps a single, incrementing suffix.
const BROADCAST_COPY_LABEL = " (Copy "
const BROADCAST_COPY_SUFFIX = / \(Copy \d+\)$/
/** Escapes a string for safe interpolation into a `RegExp` source. */
const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// The template start step each template-capable channel's flows open with;
// a channel without one has no page-bound flows to validate.
const templateStepTypeByChannel: Partial<Record<ChannelType, string>> = {
  whatsapp: stepTypes.enum.sendWaTemplateMessage,
  messenger: stepTypes.enum.sendMessengerTemplateMessage,
}

type ContactInboxRow = typeof contactInboxModel.$inferSelect
type SelectOptionRow = { id: string; name: string }

// Scopes a template lookup to a workspace, optionally narrowing it to the chosen
// integration so a template can only be paired with its own page.
type BroadcastTemplateLookup = {
  workspaceId: string
  templateIds: string[]
  integrationWhatsappId?: string | null
  integrationMessengerId?: string | null
}

type BroadcastTemplateLoader = (
  lookup: BroadcastTemplateLookup,
) => Promise<BroadcastTemplateDetail[]>

/**
 * One chosen template of a broadcast. A multi-page broadcast pins each
 * template to the page (`inboxId`) it was picked for; a legacy single-page
 * broadcast scopes by the integration id columns instead.
 */
export type BroadcastTemplateSelection = {
  templateId: string
  inboxId?: string | null
  integrationWhatsappId?: string | null
  integrationMessengerId?: string | null
  /** The params submitted for this template, checked against its stored buttons. */
  templateData?: Record<string, unknown> | null
}

/** One page of a multi-page broadcast as submitted by the form. */
export type BroadcastTargetInput = {
  inboxId: string
  /** The flow this page runs (a flow's template start step is bound to one page). */
  flowId?: string
  templateId?: string
  templateData?: Record<string, unknown>
  buttons?: BroadcastTemplateButton[]
}

/**
 * The copied resources a broadcast payload points at: its own flow, its pages'
 * and its template buttons' flows, and every id its audience filter names
 * (sequence, keyword, ref link, flow, ...).
 */
const broadcastReferencedParents = (data: {
  flowId?: string
  buttons?: BroadcastTemplateButton[]
  targets?: BroadcastTargetInput[]
  contactFilter?: unknown
}): { kind: TemplateResourceKind; resourceId: string }[] => {
  const parents = new Map<
    string,
    { kind: TemplateResourceKind; resourceId: string }
  >()
  const add = (parent: { kind: TemplateResourceKind; resourceId: string }) =>
    parents.set(`${parent.kind}:${parent.resourceId}`, parent)
  for (const id of [
    data.flowId,
    ...(data.buttons ?? []).map((button) => button.flowId),
    ...(data.targets ?? []).flatMap((target) => [
      target.flowId,
      ...(target.buttons ?? []).map((button) => button.flowId),
    ]),
  ]) {
    if (id) {
      add({ kind: "flow", resourceId: id })
    }
  }
  for (const parent of contactFilterParentsOf(data.contactFilter)) {
    add(parent)
  }
  return [...parents.values()]
}

/**
 * What the ownership check loaded about a payload's pages and flows: reused
 * by the name resolution so nothing is queried twice.
 */
type BroadcastTargetContext = {
  inboxes: Pick<InboxModel, "id" | "name">[]
  flows: Pick<FlowModel, "id" | "name">[]
}

const NO_TARGET_CONTEXT: BroadcastTargetContext = { inboxes: [], flows: [] }

/**
 * An editable draft: its target rows plus the inbox of each legacy
 * integration column, so a single-page draft saved before targets existed
 * can be reopened as a one-target form.
 */
export type BroadcastDraftRow = BroadcastModel & {
  targets: BroadcastTargetModel[]
  recurrence: Pick<BroadcastRecurrenceModel, "rule" | "occurrenceCount"> | null
  integrationWhatsapp: Pick<IntegrationWhatsappModel, "inboxId"> | null
  integrationMessenger: Pick<IntegrationMessengerModel, "inboxId"> | null
}

type BroadcastTargetRow = BroadcastTargetModel & {
  inbox: Pick<InboxModel, "id" | "name">
}

export type BroadcastAwaitingFinalization = Pick<
  BroadcastModel,
  "id" | "workspaceId" | "contactCount" | "resumeCount"
> & { handoffCompletedAt: Date }

/** Flow-button binding stored alongside a Messenger template's params. */
export type BroadcastTemplateButton = {
  id: string
  label: string
  flowId?: string
}

/**
 * The validated create-broadcast payload, re-applied to an existing draft.
 * Structurally identical to the builder's `createBroadcastRequest` output —
 * declared here so the service stays independent of the app layer.
 */
export type UpdateDraftBroadcastData = {
  channel: ChannelType
  flowId?: string
  templateId?: string
  integrationWhatsappId?: string
  integrationMessengerId?: string
  templateData?: Record<string, unknown>
  buttons?: BroadcastTemplateButton[]
  /** Pages (with their own template) of a multi-page broadcast. */
  targets?: BroadcastTargetInput[]
  subaction: BroadcastSubaction
  schedulesType: BroadcastScheduleType
  schedulesAt: string | null
  /** The repeat rule; present if and only if `schedulesType` is `recurring`. */
  recurrence?: RecurrenceRule | null
  contactFilter?: ContactFilterCriteriaInput | null
  saveAsDraft?: boolean
} & BroadcastSendLimit

export type BroadcastCalendarRow = BroadcastModel & {
  flow: Pick<FlowModel, "id" | "name"> | null
  integrationWhatsapp: Pick<IntegrationWhatsappModel, "id" | "name"> | null
  integrationMessenger: Pick<IntegrationMessengerModel, "id" | "name"> | null
  targets: BroadcastTargetRow[]
}

/**
 * Selections to validate/name a payload by: one per target that carries a
 * template, else the legacy single template scoped by its integration ids.
 */
export const broadcastTemplateSelections = (
  data: Pick<
    UpdateDraftBroadcastData,
    | "templateId"
    | "integrationWhatsappId"
    | "integrationMessengerId"
    | "targets"
    | "templateData"
  >,
): BroadcastTemplateSelection[] => {
  const targetSelections = (data.targets ?? []).flatMap((target) =>
    target.templateId
      ? [
          {
            templateId: target.templateId,
            inboxId: target.inboxId,
            templateData: target.templateData,
          },
        ]
      : [],
  )
  if (targetSelections.length > 0 || !data.templateId) {
    return targetSelections
  }
  return [
    {
      templateId: data.templateId,
      integrationWhatsappId: data.integrationWhatsappId,
      integrationMessengerId: data.integrationMessengerId,
      templateData: data.templateData,
    },
  ]
}

// Only a template send stores params. Without a templateId the payload is a
// flow send, so a `templateData` the form left behind (switching template ->
// flow) must not survive. Button bindings are kept without params too: an API
// send that gives only the flows its buttons run has no params to store, and
// dropping the bindings would lose the flows with them.
const buildStoredTemplateData = (input: {
  templateId?: string | null
  templateData?: Record<string, unknown> | null
  buttons?: BroadcastTemplateButton[]
}): Record<string, unknown> | null => {
  const buttons = input.buttons ?? []
  return input.templateId && (input.templateData || buttons.length > 0)
    ? { ...input.templateData, buttons }
    : null
}

export type { BroadcastValidationField } from "../errors"
export { BroadcastValidationException } from "../errors"

type BroadcastPayloadRule = {
  violated: boolean
  message: string
  field: BroadcastValidationField
}

/**
 * The single normalization `create` and `updateDraft` both apply to an
 * already-validated payload before it is persisted — ownership checks,
 * naming, column build, and the target rows themselves all read from the
 * result, never from the raw payload again. Only a TARGETS-FORM send is
 * touched (template or flow, symmetrically):
 * - A draft (`saveAsDraft`) keeps every target, empty ones included, so
 *   reopening the draft preserves the page selection.
 * - A non-draft (scheduled/sending) drops targets with neither a
 *   `templateId` nor a `flowId` — they have nothing to deliver — and, if
 *   that empties the list entirely, throws rather than falling through:
 *   `buildBroadcastColumns`/`resolveBroadcastTargetMode` treats an empty
 *   `targets` array as `targetMode: "channel"` and restores the legacy
 *   single-page columns, which would blast the whole channel audience
 *   instead of the intended pages. `assertDraftPayload`'s
 *   `isTargetsTemplateSendWithoutTemplate`/`isTargetsFlowSendWithoutFlow`
 *   rules already refuse this payload before it reaches here for anything
 *   routed through `create`/`updateDraft`'s own validation; this throw is
 *   defense-in-depth so no other caller of this helper can silently fall
 *   back to channel mode.
 * A legacy channel-mode payload (no targets at all) passes through
 * unchanged.
 */
export const resolveBroadcastTargetsToPersist = (
  data: UpdateDraftBroadcastData,
): UpdateDraftBroadcastData => {
  const targets = data.targets ?? []
  const dropsEmptyTargets = targets.length > 0 && !data.saveAsDraft
  if (!dropsEmptyTargets) {
    return data
  }

  const readyTargets = targets.filter(
    (target) => target.templateId || target.flowId,
  )
  if (readyTargets.length === 0) {
    throw new BroadcastValidationException(
      "Select a template or flow for at least one page",
      "targets",
    )
  }
  return { ...data, targets: readyTargets }
}

/**
 * Runtime shape-check for `Broadcast.contactFilter`, an untyped jsonb column
 * (`unknown`, not `ContactFilterCriteriaInput`) — used by
 * `resend` before handing a persisted filter to the insert (after
 * `assertNoRestrictedContactFilter` has refused any restricted condition).
 *
 * `operator` is checked against the exact `"and" | "or"` union the type
 * declares, not merely for presence: `applyContactFilter` branches only on
 * `=== "or"`, so any other stored value would silently degrade to `AND` and
 * resend to a *different* audience than the one the filter describes.
 *
 * Every condition's `field` is checked against `contactFilterFields`
 * (`@chatbotx.io/database/partials`) — the same enum the SQL builder's
 * `buildConditionWhere` switch is written against. This is NOT optional:
 * `buildConditionWhere`'s `default` case returns `{}` for an unrecognised
 * field, `applyContactFilter` then filters out every empty where, and an
 * all-conditions-unknown filter collapses to `{}` — i.e. *no* filtering at
 * all, silently sending to the full workspace audience instead of the
 * narrower one the stored filter describes. Rejecting the whole filter here
 * reproduces the pre-refactor behaviour, where a failed
 * `contactFilterCriteriaSchema.safeParse` dropped the whole filter and the
 * resend fell back to the full eligible audience — the same fallback, just
 * reached deliberately instead of by accident.
 *
 * Per-field `value`/`timezone` shape (e.g. `timezone` string length) is
 * still unvalidated here — the full per-condition schema lives in
 * `apps/builder`, which this package cannot import — but an unknown/renamed
 * `field` is exactly the case that previously produced a silently-widened
 * audience, so it is the one this function must not let through.
 */
const isContactFilterShape = (
  value: unknown,
): value is ContactFilterCriteriaInput => {
  if (typeof value !== "object" || value === null) {
    return false
  }
  const { operator, conditions } = value as {
    operator?: unknown
    conditions?: unknown
  }
  if (
    !((operator === "and" || operator === "or") && Array.isArray(conditions))
  ) {
    return false
  }
  return conditions.every((condition) => {
    if (typeof condition !== "object" || condition === null) {
      return false
    }
    const { field } = condition as { field?: unknown }
    return contactFilterFields.safeParse(field).success
  })
}

/**
 * A caller who may not view email, phone or WhatsApp ID must not send, copy or
 * change an audience filter that uses them: dropping those conditions would
 * silently widen the audience, so the write is refused instead.
 */
const assertNoRestrictedContactFilter = (
  contactFilter: ContactFilterCriteriaInput | null | undefined,
  canViewEmailAndPhone: boolean,
): void => {
  if (usesRestrictedFields(contactFilter, canViewEmailAndPhone)) {
    throw new BroadcastRestrictedFilterException()
  }
}

/** A repeating broadcast cannot be armed without its rule. */
const repeatSettingsRequired = () =>
  new BroadcastValidationException("Repeat settings are required", "recurrence")

class BroadcastService extends BaseService {
  private async activateWithinPlan<T>(
    tx: DatabaseClient,
    input: {
      workspaceId: string
      channel: string
      restriction: RestrictedBroadcastPlanContext
      sendRatePerMinute: number | null | undefined
      excludeBroadcastId?: string
    },
    write: (override: { sendRatePerMinute: number }) => Promise<T>,
  ): Promise<T> {
    return await write(
      await broadcastPlanPolicyService.assertActivationAllowed(tx, {
        ...input,
        checkSlot: true,
      }),
    )
  }

  /**
   * Restricted activation of a row the caller has already locked: the rate
   * checked and stored is the submitted one, else the row's stored one.
   */
  private async activateRestrictedRow<T>(
    tx: DatabaseClient,
    input: {
      workspaceId: string
      restriction: RestrictedBroadcastPlanContext
      row: { id: string; channel: string; sendRatePerMinute: number | null }
      submittedSendRate: number | null | undefined
    },
    write: (override: { sendRatePerMinute: number }) => Promise<T>,
  ): Promise<T> {
    return await this.activateWithinPlan(
      tx,
      {
        workspaceId: input.workspaceId,
        channel: input.row.channel,
        restriction: input.restriction,
        sendRatePerMinute: resolveActivationSendRate({
          submitted: input.submittedSendRate,
          stored: input.row.sendRatePerMinute,
        }),
        excludeBroadcastId: input.row.id,
      },
      write,
    )
  }

  /**
   * Paginated broadcast list with relations — shared by the public API
   * (`GET /v1/broadcasts`) and the builder's broadcasts page.
   */
  async list(input: BroadcastListInput) {
    const pagination = getPaginationWithDefaults(input)

    const [data, total] = await Promise.all([
      broadcastRepository.listWithRelations(input),
      broadcastRepository.count(input),
    ])

    return {
      data: data.map((row) => ({
        ...row,
        recurrence:
          isRecurringTemplate(row) && row.recurrence
            ? {
                ...row.recurrence,
                nextSendAt: broadcastRecurrenceService.nextSendAtOf(
                  row.recurrence,
                ),
              }
            : null,
      })),
      pageCount: Math.ceil(total / pagination.limit),
    }
  }

  /**
   * Gates the audience read behind a non-deleted broadcast owned by this
   * workspace (resolved by id-or-name), then returns the paginated audience
   * rows. A single existence gate — callers must not re-resolve the
   * broadcast separately before calling this. Email and phone are masked
   * unless `includeEmailAndPhone`.
   */
  async listAudience(input: {
    idOrName: string
    workspaceId: string
    page?: number | null
    perPage?: number | null
    includeEmailAndPhone: boolean
  }) {
    const { limit, offset } = getPaginationWithDefaults(input)

    const broadcast = await broadcastRepository.findByIdOrName({
      idOrName: input.idOrName,
      workspaceId: input.workspaceId,
    })

    if (!broadcast) {
      throw notFoundException("Broadcast not found")
    }

    const [rows, total] = await Promise.all([
      broadcastRepository.listAudience({
        broadcastId: broadcast.id,
        limit,
        offset,
      }),
      broadcastRepository.countAudience(broadcast.id),
    ])

    return {
      data: rows.map((row) => {
        const contact = {
          id: row.contact.id,
          firstName: row.contact.firstName,
          lastName: row.contact.lastName,
          fullName: row.contact.fullName,
          email: row.contact.email,
          phoneNumber: row.contact.phoneNumber,
          avatar: row.contact.avatar,
          gender: row.contact.gender,
        }
        return {
          contactId: row.contactId,
          contact: input.includeEmailAndPhone
            ? contact
            : maskContactEmailAndPhone(contact),
          sent: row.sent,
        }
      }),
      pageCount: Math.ceil(total / limit),
    }
  }

  async findByIdOrName(input: { workspaceId: string; idOrName: string }) {
    const broadcast = await broadcastRepository.findByIdOrName(input)

    if (!broadcast) {
      throw notFoundException("Broadcast not found")
    }

    // A one-off edited from a repeating draft keeps its disarmed series row;
    // it must not present a schedule it no longer follows.
    const { recurrence } = broadcast
    if (!(recurrence && isRecurringTemplate(broadcast))) {
      return { ...broadcast, recurrence: null }
    }
    return {
      ...broadcast,
      recurrence: {
        ...recurrence,
        nextSendAt: broadcastRecurrenceService.nextSendAtOf(recurrence),
        upcomingRuns: recurrence.nextRunAt
          ? broadcastRecurrenceService.upcomingRunsOf(
              recurrence,
              new Date(),
              UPCOMING_RUNS_IN_DETAIL,
            )
          : [],
      },
    }
  }

  /**
   * The template params a contact on `inboxId` was sent with — a multi-page
   * broadcast keeps them per target, a legacy row on the broadcast itself.
   * `integrationWhatsappId` is the legacy column only; a multi-page broadcast
   * leaves it null so the caller derives the integration from the inbox.
   */
  async findByIdForResponse(input: {
    workspaceId: string
    broadcastId: string
    inboxId: string
  }): Promise<{
    id: string
    integrationWhatsappId: string | null
    templateData: WaTemplateParams | null
  } | null> {
    const row = await db.query.broadcastModel.findFirst({
      where: {
        id: input.broadcastId,
        workspaceId: input.workspaceId,
        deletedAt: { isNull: true },
      },
      columns: {
        id: true,
        integrationWhatsappId: true,
        templateId: true,
        templateData: true,
        targetMode: true,
      },
      with: {
        targets: {
          columns: { inboxId: true, templateId: true, templateData: true },
        },
      },
    })

    if (!row) {
      return null
    }

    const templateSend = resolveBroadcastTemplateSend(row, input.inboxId)
    return {
      id: row.id,
      integrationWhatsappId: row.integrationWhatsappId,
      templateData: (templateSend?.templateData ??
        null) as WaTemplateParams | null,
    }
  }

  async listOptions(input: {
    workspaceId: string
    channel: ChannelType
  }): Promise<SelectOptionRow[]> {
    return await db
      .select({
        id: broadcastModel.id,
        name: broadcastModel.name,
      })
      .from(broadcastModel)
      .where(
        and(
          eq(broadcastModel.workspaceId, input.workspaceId),
          eq(broadcastModel.channel, input.channel),
          isNull(broadcastModel.deletedAt),
        ),
      )
      .orderBy(desc(broadcastModel.createdAt))
      .limit(OPTION_LIST_LIMIT)
  }

  /**
   * Existing (not soft-deleted) broadcast ids from `ids`, scoped to the
   * workspace. Gates stats/contact-statistics lookups so a soft-deleted
   * broadcast reads as "not found" rather than resurfacing stale analytics.
   */
  async listExistingIds(input: {
    workspaceId: string
    ids: string[]
  }): Promise<string[]> {
    if (input.ids.length === 0) {
      return []
    }

    const rows = await db
      .select({ id: broadcastModel.id })
      .from(broadcastModel)
      .where(
        and(
          eq(broadcastModel.workspaceId, input.workspaceId),
          inArray(broadcastModel.id, input.ids),
          isNull(broadcastModel.deletedAt),
        ),
      )
    return rows.map((row) => row.id)
  }

  /**
   * One page of a broadcast's recipients for a given delivery event, with
   * contact display fields attached — shared by the public and private
   * "list broadcast contacts" routes so both call the same orchestration
   * (existence check → analytics lookup → contact-inbox fetch → row shape).
   * `conversationId` is always included: it is a superset the public
   * response schema simply doesn't declare (zod strips undeclared keys), so
   * one method safely serves both callers.
   */
  async listContactsPage(input: {
    workspaceId: string
    broadcastId: string
    eventType: BroadcastEventType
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
      broadcastId,
      eventType,
      page,
      perPage,
      canViewEmailAndPhone,
    } = input

    const [existingId] = await this.listExistingIds({
      workspaceId,
      ids: [broadcastId],
    })
    if (!existingId) {
      throw notFoundException("Broadcast not found")
    }

    const { contactInboxIds, contactEventMap, total } =
      await broadcastAnalyticsService.getContacts({
        workspaceId,
        broadcastId,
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

  /**
   * Read-only send-path guard: is `broadcastId` still eligible to receive
   * sends right now? The template send handlers and the flow dispatch guard
   * call this before delivering — a stopped/cancelled/deleted broadcast
   * returns null so the caller skips the send instead of delivering into a
   * stopped run.
   */
  async findSendableBroadcast(
    broadcastId: string,
  ): Promise<{ id: string } | null> {
    const row = await db.query.broadcastModel.findFirst({
      where: {
        id: broadcastId,
        status: { in: [...broadcastSendableStatuses.options] },
        deletedAt: { isNull: true },
      },
      columns: { id: true },
    })
    return row ?? null
  }

  /** `sending` broadcasts whose recipients were all handed off — the only ones finalizeBroadcasts may resolve. */
  async listAwaitingFinalization(): Promise<BroadcastAwaitingFinalization[]> {
    const rows = await db.query.broadcastModel.findMany({
      where: {
        status: broadcastStatuses.enum.sending,
        handoffCompletedAt: { isNotNull: true },
      },
      columns: {
        id: true,
        workspaceId: true,
        contactCount: true,
        handoffCompletedAt: true,
        resumeCount: true,
      },
    })
    return rows.filter(
      (row): row is BroadcastAwaitingFinalization =>
        row.handoffCompletedAt !== null,
    )
  }

  /** Every recipient row has been handed to its channel send job. Idempotent. */
  async markHandoffCompleted(input: { broadcastId: string }): Promise<boolean> {
    const rows = await db
      .update(broadcastModel)
      .set({ handoffCompletedAt: new Date() })
      .where(
        and(
          eq(broadcastModel.id, input.broadcastId),
          eq(broadcastModel.status, broadcastStatuses.enum.sending),
          isNull(broadcastModel.handoffCompletedAt),
        ),
      )
      .returning({ id: broadcastModel.id })
    return rows.length > 0
  }

  async countRecipientOutcomes(input: {
    broadcastId: string
  }): Promise<{ completed: number; failed: number }> {
    const [row] = await db
      .select({
        completed:
          sql<number>`count(*) filter (where ${contactsOnBroadcastsModel.deliveredAt} is not null or ${contactsOnBroadcastsModel.failedAt} is not null)`.mapWith(
            Number,
          ),
        failed:
          sql<number>`count(*) filter (where ${contactsOnBroadcastsModel.failedAt} is not null)`.mapWith(
            Number,
          ),
      })
      .from(contactsOnBroadcastsModel)
      .where(eq(contactsOnBroadcastsModel.broadcastId, input.broadcastId))
    return { completed: row?.completed ?? 0, failed: row?.failed ?? 0 }
  }

  /**
   * Up to `limit` recipients with neither a delivery nor a failure yet, in no
   * particular order (unordered, so the scan stops at `limit` matches).
   */
  async listUnresolvedRecipientContactIds(input: {
    broadcastId: string
    limit: number
  }): Promise<string[]> {
    const rows = await db.query.contactsOnBroadcastsModel.findMany({
      where: {
        broadcastId: input.broadcastId,
        deliveredAt: { isNull: true },
        failedAt: { isNull: true },
      },
      columns: { contactId: true },
      limit: input.limit,
    })
    return rows.map((row) => row.contactId)
  }

  /**
   * Terminal transition for the dispatch epoch (`resumeCount`) the caller
   * inspected; a lost race (no longer `sending`, resumed since, or a missing
   * hand-off) is a no-op.
   */
  async completeSending(input: {
    broadcastId: string
    resumeCount: number
    status: BroadcastTerminalStatus
  }): Promise<boolean> {
    const rows = await db
      .update(broadcastModel)
      .set({ status: broadcastStatuses.enum[input.status] })
      .where(
        and(
          eq(broadcastModel.id, input.broadcastId),
          eq(broadcastModel.status, broadcastStatuses.enum.sending),
          eq(broadcastModel.resumeCount, input.resumeCount),
          isNotNull(broadcastModel.handoffCompletedAt),
        ),
      )
      .returning({ id: broadcastModel.id })
    return rows.length > 0
  }

  /**
   * The restriction a repeating broadcast's TEMPLATE is checked against. Only
   * the send rate applies — a template never occupies an active slot, its runs
   * do — so no activation lock or slot count is taken for it.
   */
  private async resolveTemplateRestriction(
    workspaceId: string,
    channel: string,
  ): Promise<RestrictedBroadcastPlanContext | null> {
    return broadcastPlanPolicyService.appliesToChannel(channel)
      ? broadcastPlanPolicyService.restrictionFor(
          await broadcastPlanPolicyService.resolveForWorkspace(workspaceId),
          channel,
        )
      : null
  }

  /**
   * Arms a repeating broadcast's series and flips its template to `recurring`
   * with the next run as its schedule. The caller has already stored the rule
   * (which locks the series row) so the lock order — series row, then broadcast
   * row — holds.
   */
  private async activateRecurringTemplate(
    tx: DatabaseClient,
    input: {
      workspaceId: string
      where: SQL | undefined
      broadcast: {
        id: string
        channel: string
        sendRatePerMinute: number | null
      }
      /** The rate the caller submitted; `undefined` keeps the stored one. */
      submittedSendRate?: number | null
      recurrence: BroadcastRecurrenceModel
      restriction: RestrictedBroadcastPlanContext | null
    },
  ): Promise<BroadcastModel> {
    const now = await broadcastRecurrenceRepository.selectDbNow(tx)
    const armed = await broadcastRecurrenceService.arm(tx, {
      recurrence: input.recurrence,
      workspaceId: input.workspaceId,
      channel: input.broadcast.channel,
      sendRatePerMinute: resolveActivationSendRate({
        submitted: input.submittedSendRate,
        stored: input.broadcast.sendRatePerMinute,
      }),
      restriction: input.restriction,
      now,
    })
    const [row] = await tx
      .update(broadcastModel)
      .set({
        status: broadcastStatuses.enum.recurring,
        schedulesType: broadcastScheduleTypes.enum.recurring,
        schedulesAt: armed.nextRunAt,
        ...(armed.sendRateOverride ??
          resolveSubmittedSendRatePatch(input.submittedSendRate)),
      })
      .where(input.where)
      .returning()
    if (!row) {
      throw new ChatbotXException("Broadcast is not a draft")
    }
    return row
  }

  /** Shared workspace + draft-status scope reused by scheduleDraft and updateDraft. */
  private draftScope(workspaceId: string, broadcastId: string) {
    return and(
      eq(broadcastModel.id, broadcastId),
      eq(broadcastModel.workspaceId, workspaceId),
      eq(broadcastModel.status, broadcastStatuses.enum.draft),
      isNull(broadcastModel.deletedAt),
    )
  }

  /**
   * Shared workspace + current-status + not-deleted scope reused by every
   * status transition (moveToDraft, stopSending, resumeSending). Pinning the
   * `fromStatus` here is what makes each transition a single conditional
   * UPDATE rather than a read-then-write.
   */
  private transitionScope(
    workspaceId: string,
    broadcastId: string,
    fromStatus: BroadcastStatus,
  ) {
    return and(
      eq(broadcastModel.id, broadcastId),
      eq(broadcastModel.workspaceId, workspaceId),
      eq(broadcastModel.status, broadcastStatuses.enum[fromStatus]),
      isNull(broadcastModel.deletedAt),
    )
  }

  async scheduleDraft(input: {
    workspaceId: string
    broadcastId: string
    schedulesType: BroadcastScheduleType
    schedulesAt: Date
    sendRatePerMinute?: number | null
    /** Replaces the saved repeat rule; omit to keep it. Only for `recurring`. */
    recurrence?: RecurrenceRule
  }): Promise<{ id: string }> {
    if (input.schedulesType === broadcastScheduleTypes.enum.recurring) {
      return await this.scheduleRecurringDraft(input)
    }
    const scope = await this.draftActivationScope(input)
    const planContext = await broadcastPlanPolicyService.resolveForWorkspace(
      input.workspaceId,
    )

    const result = await db.transaction(async (tx) => {
      const write = async (override?: { sendRatePerMinute: number | null }) => {
        const [row] = await tx
          .update(broadcastModel)
          .set({
            status: broadcastStatuses.enum.scheduled,
            schedulesType: input.schedulesType,
            schedulesAt: input.schedulesAt,
            ...override,
          })
          .where(scope)
          .returning({
            id: broadcastModel.id,
            targetMode: broadcastModel.targetMode,
          })

        if (!row) {
          throw new ChatbotXException("Broadcast is not a draft")
        }

        return row
      }

      // A draft keeps every picked page, empty ones included, so it can be
      // reopened. Scheduling is the point of no return: a page left without a
      // template (or flow) can deliver nothing, so it is dropped here.
      const scheduleWithoutPlanLimits = async () => {
        const row = await write(
          resolveSubmittedSendRatePatch(input.sendRatePerMinute),
        )
        await this.dropUndeliverableTargets(tx, row)
        return { id: row.id }
      }

      if (!broadcastPlanPolicyService.hasRestrictions(planContext)) {
        return await scheduleWithoutPlanLimits()
      }

      const [draft] = await tx
        .select({
          id: broadcastModel.id,
          channel: broadcastModel.channel,
          sendRatePerMinute: broadcastModel.sendRatePerMinute,
          targetMode: broadcastModel.targetMode,
        })
        .from(broadcastModel)
        .where(scope)
        .for("update")
        .limit(1)

      if (!draft) {
        throw new ChatbotXException("Broadcast is not a draft")
      }

      const restriction = broadcastPlanPolicyService.restrictionFor(
        planContext,
        draft.channel,
      )
      if (!restriction) {
        return await scheduleWithoutPlanLimits()
      }

      // Normalize first so target-validation errors keep precedence over plan limits.
      await this.dropUndeliverableTargets(tx, draft)

      const row = await this.activateRestrictedRow(
        tx,
        {
          workspaceId: input.workspaceId,
          restriction,
          row: draft,
          submittedSendRate: input.sendRatePerMinute,
        },
        write,
      )
      return { id: row.id }
    })

    // Mirrors `createBroadcastAction`: only an immediate send is audited as a
    // launch. A future-scheduled broadcast is NOT audited here, and the
    // worker send path (`prepare-broadcast`/`enqueue-broadcast`/
    // `process-broadcast-contacts`) emits no audit record either — so a
    // future schedule currently produces no "launch" entry at any point.
    // Reconstructing launch history from the audit log will miss those.
    // Run post-commit (mirrors `update`/`updateDraft`/`resend`) so
    // the audit enqueue's Redis round-trip never holds the Postgres
    // transaction — and its row locks — open.
    if (input.schedulesType === "now") {
      await this.audit("launch", `launched a broadcast (#${result.id})`)
    }

    return result
  }

  /**
   * `draft` -> `recurring`: stores the rule (or keeps the saved one), arms the
   * series and makes the next run the template's schedule. Nothing is sent now.
   */
  private async scheduleRecurringDraft(input: {
    workspaceId: string
    broadcastId: string
    sendRatePerMinute?: number | null
    recurrence?: RecurrenceRule
  }): Promise<{ id: string }> {
    // A run of another series is never itself repeated: it would be armed but
    // never recognised as a template, and stay `recurring` with no next run.
    const scope = and(
      this.draftScope(input.workspaceId, input.broadcastId),
      isNull(broadcastModel.occurrenceAt),
    )

    const row = await db.transaction(async (tx) => {
      // Unlocked existence check: the series row must be locked BEFORE the
      // broadcast row, and the guarded UPDATE below still rejects a stale draft.
      const [draft] = await tx
        .select({
          id: broadcastModel.id,
          channel: broadcastModel.channel,
          sendRatePerMinute: broadcastModel.sendRatePerMinute,
          targetMode: broadcastModel.targetMode,
        })
        .from(broadcastModel)
        .where(scope)
        .limit(1)
      if (!draft) {
        throw new ChatbotXException("Broadcast is not a draft")
      }

      const recurrence = input.recurrence
        ? await broadcastRecurrenceService.upsertRule(tx, {
            workspaceId: input.workspaceId,
            broadcastId: draft.id,
            rule: input.recurrence,
          })
        : (
            await broadcastRecurrenceRepository.lockForWrite(tx, {
              workspaceId: input.workspaceId,
              broadcastIds: [draft.id],
            })
          )[0]
      if (!recurrence) {
        throw repeatSettingsRequired()
      }

      await this.dropUndeliverableTargets(tx, draft)
      return await this.activateRecurringTemplate(tx, {
        workspaceId: input.workspaceId,
        where: scope,
        broadcast: draft,
        submittedSendRate: input.sendRatePerMinute,
        recurrence,
        restriction: await this.resolveTemplateRestriction(
          input.workspaceId,
          draft.channel,
        ),
      })
    })

    await this.auditRecurrenceStarted(row.id)
    return { id: row.id }
  }

  /** Every path that arms a series records the same entry. */
  private async auditRecurrenceStarted(broadcastId: string): Promise<void> {
    await this.audit(
      "broadcast_recurrence_started",
      `started a repeating broadcast (#${broadcastId})`,
    )
  }

  /**
   * Removes a targets-mode broadcast's rows that can deliver nothing — neither
   * a template nor a flow — so an unconfigured page is skipped at send time
   * instead of failing every recipient on it. Throws rather than schedule a
   * targets-mode broadcast with no deliverable page at all (an empty target
   * list is a real "nobody" audience, not a channel fallback), including the
   * case where every page's row has already cascaded away with its inbox. A
   * legacy channel-mode broadcast has no target rows by design and is left
   * untouched.
   */
  private async dropUndeliverableTargets(
    tx: DatabaseClient,
    broadcast: { id: string; targetMode: string | null },
  ): Promise<void> {
    if (!usesBroadcastTargets(broadcast)) {
      return
    }
    const targets = await tx.query.broadcastTargetModel.findMany({
      where: { broadcastId: broadcast.id },
      columns: { inboxId: true, flowId: true, templateId: true },
    })
    const undeliverableInboxIds = targets
      .filter((target) => !(target.templateId || target.flowId))
      .map((target) => target.inboxId)
    if (undeliverableInboxIds.length === targets.length) {
      throw new BroadcastValidationException(
        "Select a template or flow for at least one page",
        "targets",
      )
    }
    if (undeliverableInboxIds.length === 0) {
      return
    }
    await tx
      .delete(broadcastTargetModel)
      .where(
        and(
          eq(broadcastTargetModel.broadcastId, broadcast.id),
          inArray(broadcastTargetModel.inboxId, undeliverableInboxIds),
        ),
      )
  }

  /**
   * One status transition of a repeating broadcast's TEMPLATE. Locks the series
   * row first, then moves the broadcast row with a guarded UPDATE; a miss
   * throws, which rolls the lock back. The caller finishes the series side
   * (arm / disarm) with the returned rows.
   */
  private async transitionRecurringTemplate(
    tx: DatabaseClient,
    input: {
      workspaceId: string
      broadcastId: string
      from: readonly BroadcastStatus[]
      set: PgUpdateSetSource<typeof broadcastModel>
      failure: string
    },
  ) {
    const [recurrence] = await broadcastRecurrenceRepository.lockForWrite(tx, {
      workspaceId: input.workspaceId,
      broadcastIds: [input.broadcastId],
    })
    if (!recurrence) {
      throw new ChatbotXException(input.failure)
    }
    const [row] = await tx
      .update(broadcastModel)
      .set(input.set)
      .where(
        and(
          eq(broadcastModel.id, input.broadcastId),
          eq(broadcastModel.workspaceId, input.workspaceId),
          inArray(broadcastModel.status, [...input.from]),
          eq(
            broadcastModel.schedulesType,
            broadcastScheduleTypes.enum.recurring,
          ),
          isNull(broadcastModel.occurrenceAt),
          isNull(broadcastModel.deletedAt),
        ),
      )
      .returning({
        id: broadcastModel.id,
        channel: broadcastModel.channel,
        sendRatePerMinute: broadcastModel.sendRatePerMinute,
      })
    if (!row) {
      throw new ChatbotXException(input.failure)
    }
    return { recurrence, row }
  }

  /**
   * `scheduled` -> `draft`. Bumps `resumeCount` (the dispatch epoch) so a
   * still-running stale `prepareBroadcast` for the old schedule loses its
   * pinned promotion UPDATE if this round-trips back through `scheduleDraft`.
   */
  async moveToDraft(input: {
    workspaceId: string
    broadcastId: string
  }): Promise<{ id: string }> {
    return await withBroadcastStateChangeCooldown(input.broadcastId, () =>
      this.moveToDraftNow(input),
    )
  }

  private async moveToDraftNow(input: {
    workspaceId: string
    broadcastId: string
  }): Promise<{ id: string }> {
    const [row] = await db
      .update(broadcastModel)
      .set({
        status: broadcastStatuses.enum.draft,
        contactCount: null,
        handoffCompletedAt: null,
        resumeCount: sql`${broadcastModel.resumeCount} + 1`,
        ...CLEARED_STATUS_REASON,
      })
      .where(
        and(
          this.transitionScope(
            input.workspaceId,
            input.broadcastId,
            "scheduled",
          ),
          // A run belongs to its series' schedule; as a draft it would vanish
          // from the list, so only the series itself can be unscheduled.
          isNull(broadcastModel.occurrenceAt),
        ),
      )
      .returning({ id: broadcastModel.id })

    if (!row) {
      return await this.moveRecurringToDraft(input)
    }

    await this.audit(
      "broadcast_moved_to_draft",
      `moved broadcast (#${row.id}) to draft`,
    )
    return row
  }

  /**
   * The WHERE a one-off draft is scheduled through (`scheduleDraft`, and
   * `updateDraft` when it sends). Scheduling on top of recipients a prepare
   * interrupted by `moveToDraft` left behind would send to the old audience,
   * so the draft is refused (and its cleanup queued again) while its previous
   * prepare job is still live — its last chunk may not be committed yet — or
   * leftover rows remain. The scope is pinned to the epoch read before those
   * checks: a moveToDraft round-trip in between bumps it, so the write then
   * matches nothing. Runs before the write's transaction so it holds no lock
   * while waiting on the database or the queue.
   */
  private async draftActivationScope(input: {
    workspaceId: string
    broadcastId: string
  }): Promise<SQL | undefined> {
    const scope = this.draftScope(input.workspaceId, input.broadcastId)
    const draft = await db.query.broadcastModel.findFirst({
      where: {
        id: input.broadcastId,
        workspaceId: input.workspaceId,
        status: broadcastStatuses.enum.draft,
        deletedAt: { isNull: true },
      },
      columns: { resumeCount: true },
    })
    // Not this workspace's draft: the write reports it, nothing is queued.
    if (!draft) {
      return scope
    }

    if (
      (await this.isPrepareJobLive(input.broadcastId)) ||
      (await hasBroadcastRecipients(input.broadcastId)) ||
      (await contactInfoCaptureRepository.existsForSource({
        workspaceId: input.workspaceId,
        sourceType: "broadcast",
        sourceId: input.broadcastId,
      }))
    ) {
      await this.queueDraftRecipientsPurge({ ...input, requester: "draft" })
      throw new ChatbotXException(
        "Broadcast is still clearing recipients from its previous schedule. Try again in a moment.",
      )
    }
    return and(scope, eq(broadcastModel.resumeCount, draft.resumeCount))
  }

  /** Whether the broadcast's prepare job is still queued or running, so it may still write recipients. */
  private async isPrepareJobLive(broadcastId: string): Promise<boolean> {
    const job = await scheduleQueue.getJob(broadcastPrepareJobId(broadcastId))
    if (!job) {
      return false
    }
    const state = await job.getState()
    return state !== "failed" && state !== "completed"
  }

  /**
   * Queues the background cleanup of the recipients a prepare left on a draft
   * and the contact-info captures of its previous run.
   * One job per draft and requester: asking again while it is queued or
   * running is a no-op, and an empty draft costs one empty pass.
   */
  async queueDraftRecipientsPurge(input: {
    workspaceId: string
    broadcastId: string
    requester: BroadcastDraftPurgeRequester
  }): Promise<void> {
    const { workspaceId, broadcastId, requester } = input
    await scheduleQueue.add(
      ScheduleJobData.purgeDraftBroadcastRecipients,
      {
        type: ScheduleJobData.purgeDraftBroadcastRecipients,
        data: { workspaceId, broadcastId },
      },
      {
        jobId: broadcastDraftPurgeJobId(broadcastId, requester),
        removeOnComplete: true,
        removeOnFail: true,
      },
    )
  }

  /**
   * One bounded pass of a draft's leftover cleanup (recipients, then the
   * contact-info captures of the previous run, sharing one time budget); `done`
   * once both drain. Each chunk deletes only while the broadcast is still a
   * draft, and anything a pass misses keeps `scheduleDraft` refusing, which
   * queues the cleanup again.
   */
  async purgeDraftRecipients(input: {
    workspaceId: string
    broadcastId: string
  }): Promise<{ done: boolean }> {
    const deadline = Date.now() + DRAFT_PURGE_MAX_RUN_DURATION_MS
    const recipients = await purgeBroadcastRecipients({
      broadcastId: input.broadcastId,
      chunkSize: DRAFT_PURGE_CHUNK_SIZE,
      interChunkDelayMs: DRAFT_PURGE_INTER_CHUNK_DELAY_MS,
      maxRunDurationMs: DRAFT_PURGE_MAX_RUN_DURATION_MS,
      onlyWhileDraft: true,
    })
    if (recipients.stopReason !== "drained") {
      return { done: false }
    }

    const captures = await purgeBroadcastCaptures({
      workspaceId: input.workspaceId,
      broadcastId: input.broadcastId,
      chunkSize: DRAFT_PURGE_CHUNK_SIZE,
      interChunkDelayMs: DRAFT_PURGE_INTER_CHUNK_DELAY_MS,
      maxRunDurationMs: Math.max(0, deadline - Date.now()),
      onlyWhileDraft: true,
    })
    return { done: captures.stopReason === "drained" }
  }

  /** A repeating broadcast, running or paused, back to an editable draft; its series is stopped. */
  private async moveRecurringToDraft(input: {
    workspaceId: string
    broadcastId: string
  }): Promise<{ id: string }> {
    const row = await db.transaction(async (tx) => {
      const moved = await this.transitionRecurringTemplate(tx, {
        ...input,
        from: [
          broadcastStatuses.enum.recurring,
          broadcastStatuses.enum.cancelled,
        ],
        set: {
          status: broadcastStatuses.enum.draft,
          resumeCount: sql`${broadcastModel.resumeCount} + 1`,
          ...CLEARED_STATUS_REASON,
        },
        failure: "Broadcast is no longer scheduled",
      })
      await broadcastRecurrenceService.disarm(tx, {
        recurrence: moved.recurrence,
        reason: "draft",
        now: await broadcastRecurrenceRepository.selectDbNow(tx),
      })
      return moved.row
    })
    await this.audit(
      "broadcast_moved_to_draft",
      `moved broadcast (#${row.id}) to draft`,
    )
    return { id: row.id }
  }

  /** `sending` -> `cancelled`; a repeating broadcast is paused instead (`recurring` -> `cancelled`). */
  async stopSending(input: {
    workspaceId: string
    broadcastId: string
  }): Promise<{ id: string }> {
    return await withBroadcastStateChangeCooldown(input.broadcastId, () =>
      this.stopSendingNow(input),
    )
  }

  private async stopSendingNow(input: {
    workspaceId: string
    broadcastId: string
  }): Promise<{ id: string }> {
    const [row] = await db
      .update(broadcastModel)
      .set({ status: broadcastStatuses.enum.cancelled })
      .where(
        this.transitionScope(input.workspaceId, input.broadcastId, "sending"),
      )
      .returning({ id: broadcastModel.id })

    if (!row) {
      return await this.pauseRecurringTemplate(input)
    }

    await this.audit("broadcast_stopped", `stopped a broadcast (#${row.id})`)

    return row
  }

  /** Pauses a repeating broadcast: no new runs start, a run already sending carries on. */
  private async pauseRecurringTemplate(input: {
    workspaceId: string
    broadcastId: string
  }): Promise<{ id: string }> {
    const row = await db.transaction(async (tx) => {
      const paused = await this.transitionRecurringTemplate(tx, {
        ...input,
        from: [broadcastStatuses.enum.recurring],
        set: { status: broadcastStatuses.enum.cancelled },
        failure: "Broadcast is not in progress",
      })
      await broadcastRecurrenceService.disarm(tx, {
        recurrence: paused.recurrence,
        reason: "paused",
        now: await broadcastRecurrenceRepository.selectDbNow(tx),
      })
      return paused.row
    })
    await this.audit("broadcast_stopped", `paused a broadcast (#${row.id})`)
    return { id: row.id }
  }

  /**
   * Stops every `sending` broadcast that sends through `inboxId` because its
   * channel account is blocked from sending, recording why on each row (and on
   * the series of a run, which is paused so no new run starts). One
   * transaction: the stop and the series pause land together or not at all.
   * Idempotent: a second call finds nothing `sending`.
   */
  async stopSendingForBlockedAccount(input: {
    workspaceId: string
    inboxId: string
    channel: string
    reason: ChannelErrorReason
    errorMessage: string
  }): Promise<{ stoppedIds: string[] }> {
    const statusReason = resolveBroadcastStatusReason(input.reason)
    if (statusReason === null) {
      return { stoppedIds: [] }
    }
    const reasonColumns = {
      statusReason,
      statusErrorMessage: truncateStatusErrorMessage(input.errorMessage),
      statusInboxId: input.inboxId,
    }

    const stoppedIds = await db.transaction(async (tx) => {
      const sending = await broadcastRepository.listSendingIdsForInbox(
        input,
        tx,
      )
      if (sending.length === 0) {
        return []
      }
      const ids = sending.map((row) => row.id)
      // Series rows are locked before broadcast rows, as everywhere else.
      const parentIds = [
        ...new Set(
          sending.flatMap((row) =>
            row.parentBroadcastId === null ? [] : [row.parentBroadcastId],
          ),
        ),
      ]
      const series = await broadcastRecurrenceRepository.lockForWrite(tx, {
        workspaceId: input.workspaceId,
        broadcastIds: parentIds,
      })

      const stopped = await tx
        .update(broadcastModel)
        .set({ status: broadcastStatuses.enum.cancelled, ...reasonColumns })
        .where(
          and(
            eq(broadcastModel.workspaceId, input.workspaceId),
            inArray(broadcastModel.id, ids),
            eq(broadcastModel.status, broadcastStatuses.enum.sending),
            isNull(broadcastModel.deletedAt),
          ),
        )
        .returning({
          id: broadcastModel.id,
          parentBroadcastId: broadcastModel.parentBroadcastId,
        })

      // Only series with a run this block actually stopped are paused: a run
      // that ended or was stopped since the list was read leaves its series be.
      const stoppedParentIds = new Set(
        stopped.flatMap((row) =>
          row.parentBroadcastId === null ? [] : [row.parentBroadcastId],
        ),
      )
      await this.pauseSeriesForBlockedAccount(tx, {
        workspaceId: input.workspaceId,
        series: series.filter((recurrence) =>
          stoppedParentIds.has(recurrence.broadcastId),
        ),
        reasonColumns,
      })
      return stopped.map((row) => row.id)
    })

    if (stoppedIds.length > 0) {
      await this.audit(
        "broadcast_stopped",
        `stopped ${stoppedIds.length} broadcast(s) because the channel account is blocked from sending`,
      )
    }
    return { stoppedIds }
  }

  /** Pauses (`recurring` -> `cancelled`) the locked series whose template is still running; others are left alone. */
  private async pauseSeriesForBlockedAccount(
    tx: DatabaseClient,
    input: {
      workspaceId: string
      series: BroadcastRecurrenceModel[]
      reasonColumns: {
        statusReason: BroadcastStatusReason
        statusErrorMessage: string
        statusInboxId: string
      }
    },
  ): Promise<void> {
    if (input.series.length === 0) {
      return
    }
    const paused = await tx
      .update(broadcastModel)
      .set({
        status: broadcastStatuses.enum.cancelled,
        ...input.reasonColumns,
      })
      .where(
        and(
          eq(broadcastModel.workspaceId, input.workspaceId),
          inArray(
            broadcastModel.id,
            input.series.map((recurrence) => recurrence.broadcastId),
          ),
          eq(broadcastModel.status, broadcastStatuses.enum.recurring),
          eq(
            broadcastModel.schedulesType,
            broadcastScheduleTypes.enum.recurring,
          ),
          isNull(broadcastModel.occurrenceAt),
          isNull(broadcastModel.deletedAt),
        ),
      )
      .returning({ id: broadcastModel.id })
    const pausedIds = new Set(paused.map((row) => row.id))
    const now = await broadcastRecurrenceRepository.selectDbNow(tx)
    for (const recurrence of input.series) {
      if (pausedIds.has(recurrence.broadcastId)) {
        await broadcastRecurrenceService.disarm(tx, {
          recurrence,
          reason: "paused",
          now,
        })
      }
    }
  }

  /**
   * `cancelled` -> `sending`, in a single pinned UPDATE. Clearing
   * `handoffCompletedAt` here (rather than a separate statement) closes both
   * the stop-after-handoff hole and the finalize race: `completeSending`
   * requires `handoffCompletedAt IS NOT NULL`, so a stale finalize read that
   * ran before this UPDATE loses.
   *
   * `contactCount IS NOT NULL` excludes never-prepared cancelled rows —
   * e.g. a `scheduled` broadcast cancelled by workspace teardown
   * (`campaign-cleanup.ts`) before `prepareBroadcast` ever ran. Those rows
   * have no `ContactOnBroadcast` recipients, so resuming them would flip
   * straight to `sent` with zero deliveries. `contactCount` survives
   * `stopSending` and is only cleared by `moveToDraft`, so it reliably
   * distinguishes "was actually sending" from "never prepared".
   */
  async resumeSending(input: {
    workspaceId: string
    broadcastId: string
    sendRatePerMinute?: number | null
  }): Promise<{ id: string; nextRunAt?: Date }> {
    return await withBroadcastStateChangeCooldown(input.broadcastId, () =>
      this.resumeSendingNow(input),
    )
  }

  private async resumeSendingNow(input: {
    workspaceId: string
    broadcastId: string
    sendRatePerMinute?: number | null
  }): Promise<{ id: string; nextRunAt?: Date }> {
    const resumedSeries = await this.resumeRecurringTemplate(input)
    if (resumedSeries) {
      return resumedSeries
    }
    const planContext = await broadcastPlanPolicyService.resolveForWorkspace(
      input.workspaceId,
    )
    const scope = and(
      this.transitionScope(input.workspaceId, input.broadcastId, "cancelled"),
      isNotNull(broadcastModel.contactCount),
    )
    const write = async (
      tx: DatabaseClient,
      override?: { sendRatePerMinute: number | null },
    ) => {
      const [row] = await tx
        .update(broadcastModel)
        .set({
          status: broadcastStatuses.enum.sending,
          handoffCompletedAt: null,
          resumeCount: sql`${broadcastModel.resumeCount} + 1`,
          ...CLEARED_STATUS_REASON,
          ...override,
        })
        .where(scope)
        .returning({ id: broadcastModel.id })

      if (!row) {
        throw new ChatbotXException("Broadcast is not stopped")
      }
      return row
    }

    const submittedPatch = resolveSubmittedSendRatePatch(
      input.sendRatePerMinute,
    )
    const resumeWithinPlan = async (tx: DatabaseClient) => {
      const [stopped] = await tx
        .select({
          id: broadcastModel.id,
          channel: broadcastModel.channel,
          sendRatePerMinute: broadcastModel.sendRatePerMinute,
        })
        .from(broadcastModel)
        .where(scope)
        .for("update")
        .limit(1)

      if (!stopped) {
        throw new ChatbotXException("Broadcast is not stopped")
      }

      const restriction = broadcastPlanPolicyService.restrictionFor(
        planContext,
        stopped.channel,
      )
      if (!restriction) {
        return await write(tx, submittedPatch)
      }

      return await this.activateRestrictedRow(
        tx,
        {
          workspaceId: input.workspaceId,
          restriction,
          row: stopped,
          submittedSendRate: input.sendRatePerMinute,
        },
        (override) => write(tx, override),
      )
    }

    const row = broadcastPlanPolicyService.hasRestrictions(planContext)
      ? await db.transaction(resumeWithinPlan)
      : await write(db, submittedPatch)

    await this.audit("broadcast_resumed", `resumed a broadcast (#${row.id})`)

    return row
  }

  /**
   * Re-arms a paused repeating broadcast. Returns null when the broadcast is
   * not a repeating one, so the one-off resume path takes over. Slots that
   * elapsed during the pause are not sent — they are accounted as skipped.
   */
  private async resumeRecurringTemplate(input: {
    workspaceId: string
    broadcastId: string
    sendRatePerMinute?: number | null
  }): Promise<{ id: string; nextRunAt: Date } | null> {
    // Routed on the broadcast itself, not on whether a series row exists: a
    // one-off edited from a repeating draft keeps its (disarmed) series row.
    const broadcast = await db.query.broadcastModel.findFirst({
      where: {
        id: input.broadcastId,
        workspaceId: input.workspaceId,
        deletedAt: { isNull: true },
      },
      columns: { schedulesType: true, occurrenceAt: true },
    })
    if (!(broadcast && isRecurringTemplate(broadcast))) {
      return null
    }
    const result = await db.transaction(async (tx) => {
      const resumed = await this.transitionRecurringTemplate(tx, {
        workspaceId: input.workspaceId,
        broadcastId: input.broadcastId,
        from: [broadcastStatuses.enum.cancelled],
        set: {
          status: broadcastStatuses.enum.recurring,
          ...CLEARED_STATUS_REASON,
        },
        failure: "Broadcast is not stopped",
      })
      const row = await this.activateRecurringTemplate(tx, {
        workspaceId: input.workspaceId,
        where: eq(broadcastModel.id, resumed.row.id),
        broadcast: resumed.row,
        submittedSendRate: input.sendRatePerMinute,
        recurrence: resumed.recurrence,
        restriction: await this.resolveTemplateRestriction(
          input.workspaceId,
          resumed.row.channel,
        ),
      })
      return { id: row.id, nextRunAt: row.schedulesAt }
    })
    await this.audit("broadcast_resumed", `resumed a broadcast (#${result.id})`)
    return result
  }

  /**
   * Soft-deletes broadcasts by stamping `deletedAt`. A `sending` broadcast
   * can never be soft-deleted (the `purgeBroadcasts` hard-delete path assumes
   * recipients are no longer being actively dispatched), so it is silently
   * excluded rather than erroring — `deletedCount < requestedCount` tells the
   * caller some ids were skipped (already deleted, foreign, or sending).
   */
  async softDeleteBroadcasts(input: {
    workspaceId: string
    ids: string[]
  }): Promise<{ deletedCount: number; requestedCount: number }> {
    const requestedCount = input.ids.length
    if (requestedCount === 0) {
      return { deletedCount: 0, requestedCount: 0 }
    }

    const rows = await db.transaction(async (tx) => {
      // Series rows first (lock order), so a delete never races a run being created.
      const series = await broadcastRecurrenceRepository.lockForWrite(tx, {
        workspaceId: input.workspaceId,
        broadcastIds: input.ids,
      })
      const deleted = await tx
        .update(broadcastModel)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(broadcastModel.workspaceId, input.workspaceId),
            inArray(broadcastModel.id, input.ids),
            ne(broadcastModel.status, broadcastStatuses.enum.sending),
            isNull(broadcastModel.deletedAt),
          ),
        )
        .returning({ id: broadcastModel.id })
      await this.retireDeletedSeries(tx, {
        deletedIds: deleted.map((row) => row.id),
        series,
      })
      return deleted
    })

    // Some requested ids can be silently skipped (already deleted, foreign,
    // or `sending`) — only audit when something actually changed.
    if (rows.length > 0) {
      await this.audit("delete", `deleted ${rows.length} broadcast(s)`)
    }

    return { deletedCount: rows.length, requestedCount }
  }

  /** Deleting a repeating broadcast stops its series and deletes the runs that are not sending. */
  private async retireDeletedSeries(
    tx: DatabaseClient,
    input: {
      deletedIds: string[]
      series: Awaited<
        ReturnType<typeof broadcastRecurrenceRepository.lockForWrite>
      >
    },
  ): Promise<void> {
    const deleted = new Set(input.deletedIds)
    const retired = input.series.filter((recurrence) =>
      deleted.has(recurrence.broadcastId),
    )
    if (retired.length === 0) {
      return
    }
    const now = await broadcastRecurrenceRepository.selectDbNow(tx)
    for (const recurrence of retired) {
      await broadcastRecurrenceService.disarm(tx, {
        recurrence,
        reason: "deleted",
        now,
      })
    }
    await tx
      .update(broadcastModel)
      .set({ deletedAt: now })
      .where(
        and(
          inArray(
            broadcastModel.parentBroadcastId,
            retired.map((recurrence) => recurrence.broadcastId),
          ),
          ne(broadcastModel.status, broadcastStatuses.enum.sending),
          isNull(broadcastModel.deletedAt),
        ),
      )
  }

  /**
   * Re-arms one recipient row for a resumed broadcast so `processBroadcastContacts`
   * picks it up again. A row that already `failedAt` stays failed — resume
   * only replays rows that were merely in-flight, not ones that terminally
   * failed. `contactKey` supports both callers: template send handlers know
   * `contactId`; the flow guard's job data only carries `contactInboxId`.
   *
   * Only while the broadcast still cannot send (the negation of
   * `findSendableBroadcast`), and serialised against resume: the broadcast row
   * is read `FOR SHARE` inside the same statement, so a resume (which updates
   * that row) waits for this reset, and one that already committed makes the
   * check false (READ COMMITTED re-reads the latest row). Without it, a job
   * that read the broadcast as stopped could reset a row after the new run
   * saw it as sent and marked its inbox drained, hiding the recipient.
   * Returns whether a row was reset.
   */
  async resetContactForResume(input: {
    broadcastId: string
    contactKey: RecipientKey
  }): Promise<boolean> {
    const stillNotSendable = exists(
      db
        .select({ id: broadcastModel.id })
        .from(broadcastModel)
        .where(
          and(
            eq(broadcastModel.id, input.broadcastId),
            or(
              notInArray(broadcastModel.status, [
                ...broadcastSendableStatuses.options,
              ]),
              isNotNull(broadcastModel.deletedAt),
            ),
          ),
        )
        .for("share"),
    )

    const reset = await db
      .update(contactsOnBroadcastsModel)
      .set({ sent: false })
      .where(
        and(
          this.recipientKeyScope(input),
          isNull(contactsOnBroadcastsModel.failedAt),
          stillNotSendable,
        ),
      )
      .returning({ contactId: contactsOnBroadcastsModel.contactId })
    return reset.length > 0
  }

  /**
   * For a send job that found its broadcast no longer sendable: re-arms the
   * recipient (`resetContactForResume`) and says whether the send goes on.
   * It does only when nothing was reset because the broadcast was resumed
   * since the caller's read (the send belongs to the new run) and the recipient
   * did not fail; otherwise the send is skipped.
   */
  async resolveSendAfterBroadcastStop(input: {
    broadcastId: string
    contactKey: RecipientKey
  }): Promise<boolean> {
    if (await this.resetContactForResume(input)) {
      return false
    }
    return (
      (await this.findSendableBroadcast(input.broadcastId)) !== null &&
      !(await this.isRecipientFailed(input))
    )
  }

  /** Whether the recipient already failed for good: tells a failed row (skip) from a resume that won the race (send). */
  private async isRecipientFailed(input: {
    broadcastId: string
    contactKey: RecipientKey
  }): Promise<boolean> {
    const [row] = await db
      .select({ failedAt: contactsOnBroadcastsModel.failedAt })
      .from(contactsOnBroadcastsModel)
      .where(this.recipientKeyScope(input))
      .limit(1)
    return row?.failedAt != null
  }

  private recipientKeyScope(input: {
    broadcastId: string
    contactKey: RecipientKey
  }): SQL | undefined {
    return and(
      eq(contactsOnBroadcastsModel.broadcastId, input.broadcastId),
      "contactId" in input.contactKey
        ? eq(contactsOnBroadcastsModel.contactId, input.contactKey.contactId)
        : eq(
            contactsOnBroadcastsModel.contactInboxId,
            input.contactKey.contactInboxId,
          ),
    )
  }

  /**
   * Marks a recipient sent only while its broadcast is still `sending` —
   * replaces an unconditional mark so a contact processed by a stale job
   * (after `stopSending`/`moveToDraft` already moved the broadcast on)
   * cannot resurrect a row that resume/cleanup has since reset or purged.
   */
  async markContactSentIfSending(input: {
    broadcastId: string
    contactId: string
  }): Promise<void> {
    await db
      .update(contactsOnBroadcastsModel)
      .set({ sent: true })
      .where(
        and(
          eq(contactsOnBroadcastsModel.broadcastId, input.broadcastId),
          eq(contactsOnBroadcastsModel.contactId, input.contactId),
          sql`EXISTS (SELECT 1 FROM "Broadcast" b WHERE b.id = ${input.broadcastId} AND b.status = ${broadcastStatuses.enum.sending})`,
        ),
      )
  }

  /** The editable form of a broadcast: only a `draft` row may be reopened. */
  async findDraft(input: {
    workspaceId: string
    broadcastId: string
  }): Promise<BroadcastDraftRow | null> {
    const row = await db.query.broadcastModel.findFirst({
      where: {
        id: input.broadcastId,
        workspaceId: input.workspaceId,
        status: broadcastStatuses.enum.draft,
        deletedAt: { isNull: true },
      },
      with: {
        targets: true,
        recurrence: { columns: { rule: true, occurrenceCount: true } },
        integrationWhatsapp: { columns: { inboxId: true } },
        integrationMessenger: { columns: { inboxId: true } },
      },
    })
    return row ?? null
  }

  /** Renames a broadcast. Distinct from `updateDraft`, which re-applies a full create payload. */
  async update(
    ctx: { workspaceId: string; id: string },
    data: { name: string },
  ): Promise<void> {
    const broadcast = await findOrFail({
      table: broadcastModel,
      where: {
        id: ctx.id,
        workspaceId: ctx.workspaceId,
        deletedAt: { isNull: true },
      },
    })

    await db
      .update(broadcastModel)
      .set(data)
      .where(eq(broadcastModel.id, broadcast.id))

    await this.audit("update", `updated a broadcast (#${broadcast.id})`)
  }

  /**
   * Validates a create payload exactly like a draft edit (channel/subaction
   * rules, page and integration ownership, template-to-page pairing, name)
   * and inserts the broadcast together with its per-page targets in one
   * transaction, so a broadcast can never exist with half of its pages.
   * Throws `BroadcastValidationException` for a rejected payload.
   */
  async create(
    input: UpdateDraftBroadcastData & {
      workspaceId: string
      canViewEmailAndPhone: boolean
    },
  ): Promise<BroadcastModel> {
    const { workspaceId, canViewEmailAndPhone, ...data } = input

    this.assertDraftPayload(data)
    const resolved = resolveBroadcastTargetsToPersist(data)
    const context = await this.assertBroadcastTargetsOwned({
      workspaceId,
      data: resolved,
    })
    const name = await this.resolveDraftBroadcastName({
      workspaceId,
      data: resolved,
      context,
    })
    const isRecurring =
      resolved.schedulesType === broadcastScheduleTypes.enum.recurring
    // A repeating broadcast is inserted as a draft and flipped to `recurring`
    // by its activation, so it can never be picked up as a one-off send.
    const status =
      resolved.saveAsDraft || isRecurring
        ? broadcastStatuses.enum.draft
        : broadcastStatuses.enum.scheduled

    const insert = async (
      tx: DatabaseClient,
      override?: { sendRatePerMinute: number },
    ) => {
      // A broadcast is installer data that cascades away with its flow: an
      // uninstall of a template that owns the flow must see (or be seen by) it.
      await assertReferencable({
        workspaceId,
        parents: broadcastReferencedParents(resolved),
        tx,
      })
      const [inserted] = await tx
        .insert(broadcastModel)
        .values({
          workspaceId,
          name,
          status,
          ...this.buildBroadcastColumns(resolved, canViewEmailAndPhone),
          ...override,
        })
        .returning()

      await this.replaceTargets(tx, inserted.id, resolved.targets ?? [])
      return isRecurring
        ? await this.attachRecurrence(tx, {
            workspaceId,
            broadcast: inserted,
            rule: resolved.recurrence,
            activate: !resolved.saveAsDraft,
          })
        : inserted
    }

    const restriction =
      !(resolved.saveAsDraft || isRecurring) &&
      broadcastPlanPolicyService.appliesToChannel(resolved.channel)
        ? broadcastPlanPolicyService.restrictionFor(
            await broadcastPlanPolicyService.resolveForWorkspace(workspaceId),
            resolved.channel,
          )
        : null

    const broadcast = await db.transaction(async (tx) => {
      if (!restriction) {
        return await insert(tx)
      }
      return await this.activateWithinPlan(
        tx,
        {
          workspaceId,
          channel: resolved.channel,
          restriction,
          sendRatePerMinute: resolved.sendRatePerMinute,
        },
        async (override) => await insert(tx, override),
      )
    })

    await this.audit("create", `created a new broadcast (#${broadcast.id})`)

    // A draft is never launched — it only leaves `draft` through
    // `scheduleBroadcastAction`, which records its own `launch` entry.
    if (resolved.schedulesType === "now" && !resolved.saveAsDraft) {
      await this.audit("launch", `launched a broadcast (#${broadcast.id})`)
    }
    if (resolved.schedulesType === "recurring" && !resolved.saveAsDraft) {
      await this.auditRecurrenceStarted(broadcast.id)
    }

    return broadcast
  }

  /**
   * Stores the rule of a freshly inserted repeating broadcast and, unless it is
   * only a draft, arms it. The broadcast row is new and unpublished here, so no
   * other transaction can contend for it.
   */
  private async attachRecurrence(
    tx: DatabaseClient,
    input: {
      workspaceId: string
      broadcast: BroadcastModel
      rule: RecurrenceRule | null | undefined
      activate: boolean
    },
  ): Promise<BroadcastModel> {
    if (!input.rule) {
      throw repeatSettingsRequired()
    }
    const recurrence = await broadcastRecurrenceService.upsertRule(tx, {
      workspaceId: input.workspaceId,
      broadcastId: input.broadcast.id,
      rule: input.rule,
    })
    if (!input.activate) {
      return input.broadcast
    }
    return await this.activateRecurringTemplate(tx, {
      workspaceId: input.workspaceId,
      where: eq(broadcastModel.id, input.broadcast.id),
      broadcast: input.broadcast,
      recurrence,
      restriction: await this.resolveTemplateRestriction(
        input.workspaceId,
        input.broadcast.channel,
      ),
    })
  }

  /**
   * The editable columns a create and a draft edit both write from the same
   * payload. Once a payload carries targets, the pages and templates live on
   * those rows: `targetMode` is pinned to `targets` and every legacy
   * single-page column stays null, so no reader can fall back to a stale
   * page even if the target rows are later cascaded away.
   */
  private buildBroadcastColumns(
    data: UpdateDraftBroadcastData,
    canViewEmailAndPhone: boolean,
  ) {
    assertNoRestrictedContactFilter(data.contactFilter, canViewEmailAndPhone)
    const targetMode = resolveBroadcastTargetMode(data.targets)
    const legacyColumns =
      targetMode === "targets"
        ? {
            flowId: null,
            templateId: null,
            templateData: null,
            integrationWhatsappId: null,
            integrationMessengerId: null,
          }
        : {
            flowId: data.flowId ?? null,
            templateId: data.templateId ?? null,
            templateData: buildStoredTemplateData(data),
            integrationWhatsappId: data.integrationWhatsappId ?? null,
            integrationMessengerId: data.integrationMessengerId ?? null,
          }

    return {
      channel: data.channel,
      subaction: data.subaction,
      targetMode,
      ...legacyColumns,
      contactFilter: data.contactFilter ?? null,
      schedulesType: data.schedulesType,
      // Persist the minute-truncated time the schema validated against.
      schedulesAt: startOfMinute(new Date(data.schedulesAt ?? new Date())),
      ...normalizeBroadcastSendLimit(data),
    }
  }

  /** Replaces the page rows of a broadcast; a delete + insert keeps removed pages from lingering. */
  private async replaceTargets(
    tx: DatabaseClient,
    broadcastId: string,
    targets: BroadcastTargetInput[],
  ): Promise<void> {
    await tx
      .delete(broadcastTargetModel)
      .where(eq(broadcastTargetModel.broadcastId, broadcastId))

    if (targets.length === 0) {
      return
    }

    await tx.insert(broadcastTargetModel).values(
      targets.map((target) => ({
        broadcastId,
        inboxId: target.inboxId,
        flowId: target.flowId ?? null,
        templateId: target.templateId ?? null,
        templateData: buildStoredTemplateData(target),
      })),
    )
  }

  /** Copies the page rows of `sourceBroadcastId` onto a new broadcast (resend/clone). */
  async copyTargets(
    tx: DatabaseClient,
    input: { sourceBroadcastId: string; broadcastId: string },
  ): Promise<void> {
    await copyBroadcastTargets(tx, input)
  }

  /**
   * Clones a broadcast into a NEW `draft`, copying its channel/subaction, the
   * legacy single-page columns or the per-page `BroadcastTarget` rows (via
   * `copyTargets`, so `targetMode` travels with them), the contact filter and
   * the schedule. The copy starts with fresh send state — a new id, no
   * counters, `draft` status — so it never inherits the source's delivery
   * history, and its name continues the `(Copy N)` numbering of the source.
   * The clone is editable and only leaves `draft` when the user sends it.
   */
  async cloneBroadcast(input: {
    workspaceId: string
    broadcastId: string
    canViewEmailAndPhone: boolean
  }): Promise<BroadcastModel> {
    const source = await db.query.broadcastModel.findFirst({
      where: {
        id: input.broadcastId,
        workspaceId: input.workspaceId,
        deletedAt: { isNull: true },
      },
    })
    if (!source) {
      throw notFoundException("Broadcast not found")
    }

    const name = await this.resolveCloneBroadcastName({
      workspaceId: input.workspaceId,
      sourceName: source.name,
    })
    const contactFilter =
      source.contactFilter as ContactFilterCriteriaInput | null
    assertNoRestrictedContactFilter(contactFilter, input.canViewEmailAndPhone)

    const cloned = await db.transaction(async (tx) => {
      const [clone] = await tx
        .insert(broadcastModel)
        .values({
          workspaceId: input.workspaceId,
          name,
          status: broadcastStatuses.enum.draft,
          channel: source.channel,
          subaction: source.subaction,
          // The layout travels with the copied target rows, so a cloned
          // multi-page broadcast can never fall back to the whole channel.
          targetMode: source.targetMode,
          flowId: source.flowId,
          templateId: source.templateId,
          templateData: source.templateData,
          integrationWhatsappId: source.integrationWhatsappId,
          integrationMessengerId: source.integrationMessengerId,
          contactFilter,
          ...normalizeBroadcastSendLimit(source),
          // A draft keeps the source schedule verbatim; a past time is only
          // rejected later, when the draft is scheduled or sent.
          schedulesType: source.schedulesType,
          schedulesAt: source.schedulesAt,
        })
        .returning()

      await this.copyTargets(tx, {
        sourceBroadcastId: source.id,
        broadcastId: clone.id,
      })
      await this.copyRecurrenceRule(tx, { source, cloneId: clone.id })
      return clone
    })
    // Audited here (not in the UI action) so the token path leaves a record too.
    await this.audit("create", `cloned a broadcast (#${cloned.id})`)
    return cloned
  }

  /** A cloned repeating broadcast keeps its rule as a draft (disarmed); a clone of a run is a plain draft. */
  private async copyRecurrenceRule(
    tx: DatabaseClient,
    input: { source: BroadcastModel; cloneId: string },
  ): Promise<void> {
    if (!isRecurringTemplate(input.source)) {
      return
    }
    const series = await broadcastRecurrenceRepository.findByBroadcastId(tx, {
      broadcastId: input.source.id,
    })
    if (series) {
      await broadcastRecurrenceRepository.insertIfMissing(tx, {
        workspaceId: input.source.workspaceId,
        broadcastId: input.cloneId,
        rule: series.rule,
      })
    }
  }

  /**
   * The name for a clone: the source name (stripped of any trailing
   * `(Copy N)` so a clone of a clone keeps one suffix) with the next free
   * copy number, continuing the sequence of existing copies of the same base.
   *
   * The highest existing number is taken in Postgres over an index-usable
   * prefix filter (no leading wildcard), so the candidate names never leave the
   * database and the scan stays cheap however many copies a workspace holds.
   * `name` is not unique, so two concurrent clones can still pick the same
   * number and produce duplicate names — acceptable for a manual, low-frequency
   * action where the result is an editable draft.
   */
  private async resolveCloneBroadcastName(input: {
    workspaceId: string
    sourceName: string
  }): Promise<string> {
    const base = input.sourceName.replace(BROADCAST_COPY_SUFFIX, "")
    // Prefix match `"<base> (Copy %"`; the exact `(Copy N)` shape and its
    // number are extracted in SQL. `base` is escaped for both the LIKE pattern
    // and the POSIX regex, and both are bound as parameters (no injection).
    const namePrefix = `${escapeLikePattern(`${base}${BROADCAST_COPY_LABEL}`)}%`
    const copyNumberPattern = `^${escapeRegExp(base)}${escapeRegExp(
      BROADCAST_COPY_LABEL,
    )}([0-9]+)\\)$`

    const [row] = await db
      .select({
        highestCopy: sql<number>`coalesce(max(substring(${broadcastModel.name} from ${copyNumberPattern})::int), 0)`,
      })
      .from(broadcastModel)
      .where(
        and(
          eq(broadcastModel.workspaceId, input.workspaceId),
          isNull(broadcastModel.deletedAt),
          ilike(broadcastModel.name, namePrefix),
        ),
      )

    return `${base}${BROADCAST_COPY_LABEL}${(row?.highestCopy ?? 0) + 1})`
  }

  /**
   * Re-applies a validated create payload to an existing draft. `saveAsDraft`
   * decides whether the row stays a draft or becomes `scheduled`, mirroring
   * `createBroadcastAction`. The conditional WHERE (`draftScope`, or
   * `draftActivationScope` when it sends) is the guard:
   * a row that is no longer a draft — or belongs to another workspace — matches
   * nothing and the update is rejected rather than silently applied.
   */
  async updateDraft(input: {
    workspaceId: string
    broadcastId: string
    canViewEmailAndPhone: boolean
    data: UpdateDraftBroadcastData
  }): Promise<{ id: string; status: BroadcastStatus }> {
    const { workspaceId } = input

    this.assertDraftPayload(input.data)
    const data = resolveBroadcastTargetsToPersist(input.data)
    const context = await this.assertBroadcastTargetsOwned({
      workspaceId,
      data,
    })

    // Still resolved on every edit: it is what rejects a missing flow or an
    // unapproved template.
    const derivedName = await this.resolveDraftBroadcastName({
      workspaceId,
      data,
      context,
    })
    const isRecurring =
      data.schedulesType === broadcastScheduleTypes.enum.recurring
    let status: BroadcastStatus = broadcastStatuses.enum.scheduled
    if (data.saveAsDraft) {
      status = broadcastStatuses.enum.draft
    } else if (isRecurring) {
      status = broadcastStatuses.enum.recurring
    }
    const scope =
      status === broadcastStatuses.enum.scheduled
        ? await this.draftActivationScope({
            workspaceId,
            broadcastId: input.broadcastId,
          })
        : this.draftScope(workspaceId, input.broadcastId)

    const planContext =
      !(data.saveAsDraft || isRecurring) &&
      broadcastPlanPolicyService.appliesToChannel(data.channel)
        ? await broadcastPlanPolicyService.resolveForWorkspace(workspaceId)
        : null
    const restriction = planContext
      ? broadcastPlanPolicyService.restrictionFor(planContext, data.channel)
      : null

    const row = await db.transaction(async (tx) => {
      await assertReferencable({
        workspaceId,
        parents: broadcastReferencedParents(data),
        tx,
      })
      if (isRecurring) {
        return await this.updateRecurringDraft(tx, {
          workspaceId,
          broadcastId: input.broadcastId,
          data,
          derivedName,
          canViewEmailAndPhone: input.canViewEmailAndPhone,
        })
      }

      await this.assertStoredFilterViewable(tx, input)

      const write = async (override?: { sendRatePerMinute: number }) => {
        const [updated] = await tx
          .update(broadcastModel)
          .set({
            // An existing name is the agent's (renamed through `update`) - an
            // edit only fills it in when it is blank.
            name: sql`COALESCE(NULLIF(BTRIM(${broadcastModel.name}), ''), ${derivedName})`,
            status,
            ...this.buildBroadcastColumns(data, input.canViewEmailAndPhone),
            ...override,
          })
          .where(scope)
          .returning({ id: broadcastModel.id })

        if (updated) {
          await this.replaceTargets(tx, updated.id, data.targets ?? [])
        }
        return updated
      }

      if (!restriction) {
        return await write()
      }

      const [draft] = await tx
        .select({ id: broadcastModel.id })
        .from(broadcastModel)
        .where(scope)
        .for("update")
        .limit(1)

      if (!draft) {
        throw new ChatbotXException("Broadcast is not a draft")
      }

      return await this.activateWithinPlan(
        tx,
        {
          workspaceId,
          channel: data.channel,
          restriction,
          sendRatePerMinute: data.sendRatePerMinute,
          excludeBroadcastId: input.broadcastId,
        },
        write,
      )
    })

    if (!row) {
      throw new ChatbotXException("Broadcast is not a draft")
    }

    // Mirrors `createBroadcastAction`: only an immediate send is audited as a
    // launch, and an edit that stays a draft never launches at all. As in
    // `scheduleDraft`, a future-scheduled broadcast produces no "launch"
    // audit entry at any point — the worker send path emits none.
    if (
      status === broadcastStatuses.enum.scheduled &&
      data.schedulesType === "now"
    ) {
      await this.audit("launch", `launched a broadcast (#${row.id})`)
    }
    if (status === broadcastStatuses.enum.recurring) {
      await this.auditRecurrenceStarted(row.id)
    }

    // `status` is the value we just wrote, so it needs no unsafe narrowing of
    // the `text`-widened enum column that `.returning()` would hand back.
    return { id: row.id, status }
  }

  /**
   * A restricted caller may not edit a draft whose stored filter uses fields
   * they cannot view: the form never shows them, so saving would drop them.
   * Read under the row lock inside the write's transaction, so an admin adding
   * a restricted condition cannot slip in between this check and the write.
   */
  private async assertStoredFilterViewable(
    tx: DatabaseClient,
    input: {
      workspaceId: string
      broadcastId: string
      canViewEmailAndPhone: boolean
    },
  ): Promise<void> {
    if (input.canViewEmailAndPhone) {
      return
    }
    const [stored] = await tx
      .select({ contactFilter: broadcastModel.contactFilter })
      .from(broadcastModel)
      .where(this.draftScope(input.workspaceId, input.broadcastId))
      .for("update")
      .limit(1)
    // No locked row means no filter was judged: the write that follows could
    // still match a row that became a draft after this read.
    if (!stored) {
      throw new ChatbotXException("Broadcast is not a draft")
    }
    assertNoRestrictedContactFilter(
      stored.contactFilter as ContactFilterCriteriaInput | null,
      input.canViewEmailAndPhone,
    )
  }

  /** The `updateDraft` write for a repeating broadcast: store the rule first (it locks the series), then the draft, then arm. */
  private async updateRecurringDraft(
    tx: DatabaseClient,
    input: {
      workspaceId: string
      broadcastId: string
      data: UpdateDraftBroadcastData
      derivedName: string
      canViewEmailAndPhone: boolean
    },
  ): Promise<{ id: string }> {
    const { workspaceId, broadcastId, data } = input
    // See `scheduleRecurringDraft`: a run is never turned into a series.
    const scope = and(
      this.draftScope(workspaceId, broadcastId),
      isNull(broadcastModel.occurrenceAt),
    )
    if (!data.recurrence) {
      throw repeatSettingsRequired()
    }

    // Unlocked check first: the series row is locked before the broadcast row.
    const [draft] = await tx
      .select({ id: broadcastModel.id })
      .from(broadcastModel)
      .where(scope)
      .limit(1)
    if (!draft) {
      throw new ChatbotXException("Broadcast is not a draft")
    }
    const recurrence = await broadcastRecurrenceService.upsertRule(tx, {
      workspaceId,
      broadcastId,
      rule: data.recurrence,
    })
    // The series is locked now; the broadcast row is locked after it.
    await this.assertStoredFilterViewable(tx, input)

    const [updated] = await tx
      .update(broadcastModel)
      .set({
        name: sql`COALESCE(NULLIF(BTRIM(${broadcastModel.name}), ''), ${input.derivedName})`,
        status: broadcastStatuses.enum.draft,
        ...this.buildBroadcastColumns(data, input.canViewEmailAndPhone),
      })
      .where(scope)
      .returning()
    if (!updated) {
      throw new ChatbotXException("Broadcast is not a draft")
    }
    await this.replaceTargets(tx, updated.id, data.targets ?? [])

    if (data.saveAsDraft) {
      return updated
    }
    return await this.activateRecurringTemplate(tx, {
      workspaceId,
      where: eq(broadcastModel.id, updated.id),
      broadcast: updated,
      recurrence,
      restriction: await this.resolveTemplateRestriction(
        workspaceId,
        updated.channel,
      ),
    })
  }

  /**
   * The channel/subaction/flow-or-template rules `createBroadcastAction`
   * enforces, as an ordered rule list so the first violated rule wins.
   */
  private assertDraftPayload(data: UpdateDraftBroadcastData): void {
    const capability = findBroadcastChannelCapability(data.channel)
    const sendsFlow = broadcastSendsFlow(data)
    const sendsTemplate = broadcastSendsTemplate(data)
    const rules: readonly BroadcastPayloadRule[] = [
      {
        violated: !capability,
        message: "Unsupported broadcast channel",
        field: "channel",
      },
      {
        violated: !capability?.subactions.includes(data.subaction),
        message: "Unsupported broadcast subaction",
        field: "subaction",
      },
      {
        violated: !(sendsFlow || sendsTemplate),
        message: "Either flow or template must be selected",
        field: "flowId",
      },
      {
        violated: hasFlowAndTemplate(data),
        message: "A broadcast sends either a flow or a template, not both",
        field: "flowId",
      },
      {
        violated: sendsTemplate && !capability?.supportsTemplateBroadcast,
        message: "Template broadcasts are not supported for this channel",
        field: "templateId",
      },
      {
        violated: isTargetsTemplateSendWithoutTemplate(data),
        message: "Select a template for at least one page",
        field: "targets",
      },
      {
        violated: isTargetsFlowSendWithoutFlow(data),
        message: "Select a flow for at least one page",
        field: "targets",
      },
      {
        violated: hasDuplicateBroadcastTarget(data),
        message: "A page can only be selected once",
        field: "targets",
      },
      {
        violated: isTemplateSendWithoutPage(data),
        message: "Select the page the template belongs to",
        field: "targets",
      },
      {
        violated:
          (data.schedulesType === broadcastScheduleTypes.enum.recurring) !==
          Boolean(data.recurrence),
        message:
          "Repeat settings are required for a repeating broadcast, and only for one",
        field: "recurrence",
      },
      {
        violated: !isAudienceRangeOrdered(data),
        message: "The end position must not be before the start position",
        field: "audienceRangeEnd",
      },
    ]

    const failed = rules.find((rule) => rule.violated)
    if (failed) {
      throw new BroadcastValidationException(failed.message, failed.field)
    }
  }

  /**
   * Integration ids and target inboxes scope the audience, so a foreign id
   * would let a broadcast target another workspace's pages. Never trust them
   * from the client. Every target inbox must belong to the workspace and
   * the broadcast's channel; a target's template must belong to that very
   * page (checked by `resolveTemplateBroadcastName` through the selection's
   * `inboxId`).
   */
  async assertBroadcastTargetsOwned(input: {
    workspaceId: string
    data: Pick<
      UpdateDraftBroadcastData,
      "channel" | "integrationWhatsappId" | "integrationMessengerId" | "targets"
    >
  }): Promise<BroadcastTargetContext> {
    const { workspaceId, data } = input
    const [messenger, whatsapp, inboxes, flows] = await Promise.all([
      data.integrationMessengerId
        ? db.query.integrationMessengerModel.findFirst({
            where: { id: data.integrationMessengerId, workspaceId },
            columns: { id: true },
          })
        : true,
      data.integrationWhatsappId
        ? db.query.integrationWhatsappModel.findFirst({
            where: { id: data.integrationWhatsappId, workspaceId },
            columns: { id: true },
          })
        : true,
      this.listOwnedTargetInboxes({
        workspaceId,
        channel: data.channel,
        inboxIds: (data.targets ?? []).map((target) => target.inboxId),
      }),
      this.listOwnedTargetFlows({
        workspaceId,
        channel: data.channel,
        targets: data.targets ?? [],
      }),
    ])

    if (!messenger) {
      throw new BroadcastValidationException(
        "Integration not found",
        "integrationMessengerId",
      )
    }
    if (!whatsapp) {
      throw new BroadcastValidationException(
        "Integration not found",
        "integrationWhatsappId",
      )
    }

    const ownedInboxIds = new Set(inboxes.map((inbox) => inbox.id))
    const everyTargetOwned = (data.targets ?? []).every((target) =>
      ownedInboxIds.has(target.inboxId),
    )
    if (!everyTargetOwned) {
      throw new BroadcastValidationException("Inbox not found", "targets")
    }

    return { inboxes, flows }
  }

  private async listOwnedTargetInboxes(input: {
    workspaceId: string
    channel: ChannelType
    inboxIds: string[]
  }): Promise<Pick<InboxModel, "id" | "name">[]> {
    const inboxIds = Array.from(new Set(input.inboxIds))
    if (inboxIds.length === 0) {
      return []
    }
    return await db.query.inboxModel.findMany({
      where: {
        id: { in: inboxIds },
        workspaceId: input.workspaceId,
        channel: input.channel,
      },
      columns: { id: true, name: true },
    })
  }

  /**
   * The flows the targets run, loaded in one batch. Each must belong to the
   * workspace, and its published version must start with the channel's
   * template step whose template lives on that very page — the send handler
   * would reject any other pairing per contact, so it is refused up front.
   */
  private async listOwnedTargetFlows(input: {
    workspaceId: string
    channel: ChannelType
    targets: readonly BroadcastTargetInput[]
  }): Promise<Pick<FlowModel, "id" | "name">[]> {
    const flowTargets = input.targets.flatMap((target) =>
      target.flowId ? [{ inboxId: target.inboxId, flowId: target.flowId }] : [],
    )
    if (flowTargets.length === 0) {
      return []
    }

    const flows = await db.query.flowModel.findMany({
      where: {
        id: { in: Array.from(new Set(flowTargets.map((t) => t.flowId))) },
        workspaceId: input.workspaceId,
      },
      columns: { id: true, name: true },
      with: {
        flowVersions: { where: { isLatest: true }, columns: { nodes: true } },
      },
    })
    const flowsById = new Map(flows.map((flow) => [flow.id, flow]))
    if (flowTargets.some((target) => !flowsById.has(target.flowId))) {
      throw new BroadcastValidationException("Flow not found", "flowId")
    }

    const stepType = templateStepTypeByChannel[input.channel]
    if (!stepType) {
      return flows
    }
    const startTemplateIdByFlowId = new Map(
      flows.map((flow) => [
        flow.id,
        findTemplateStartStep(flow.flowVersions[0]?.nodes, stepType)
          ?.templateId,
      ]),
    )
    const startTemplateIds = Array.from(
      new Set(
        flows.flatMap((flow) => {
          const templateId = startTemplateIdByFlowId.get(flow.id)
          return templateId ? [templateId] : []
        }),
      ),
    )
    const templates = await this.loadTemplateDetails(input.channel, {
      workspaceId: input.workspaceId,
      templateIds: startTemplateIds,
    })
    const inboxIdByTemplateId = new Map(
      templates.map((template) => [template.id, template.inboxId]),
    )

    const everyFlowOnItsPage = flowTargets.every((target) => {
      const templateId = startTemplateIdByFlowId.get(target.flowId)
      return (
        templateId !== undefined &&
        inboxIdByTemplateId.get(templateId) === target.inboxId
      )
    })
    if (!everyFlowOnItsPage) {
      throw new BroadcastValidationException(
        "The flow's template does not belong to the selected page",
        "targets",
      )
    }

    return flows.map(({ id, name }) => ({ id, name }))
  }

  /**
   * The stored name: page-prefixed template names, else page-prefixed flow
   * names (multi-page), else the legacy flow's name, else the default.
   */
  private async resolveDraftBroadcastName(input: {
    workspaceId: string
    data: UpdateDraftBroadcastData
    context?: BroadcastTargetContext
  }): Promise<string> {
    const { data, workspaceId, context = NO_TARGET_CONTEXT } = input

    const selections = broadcastTemplateSelections(data)
    if (selections.length > 0) {
      return await this.requireTemplateName({
        workspaceId,
        channel: data.channel,
        selections,
      })
    }

    const flowTargetName = this.resolveFlowTargetsName(data, context)
    if (flowTargetName) {
      return flowTargetName
    }

    return data.flowId
      ? await this.requireFlowName(workspaceId, data.flowId)
      : DEFAULT_BROADCAST_NAME
  }

  /** `"Page - flow"` per flow target, joined like the template naming. */
  private resolveFlowTargetsName(
    data: UpdateDraftBroadcastData,
    context: BroadcastTargetContext,
  ): string | null {
    const inboxNameById = new Map(context.inboxes.map((i) => [i.id, i.name]))
    const flowNameById = new Map(context.flows.map((f) => [f.id, f.name]))
    const segments = (data.targets ?? []).flatMap((target) => {
      const flowName = target.flowId ? flowNameById.get(target.flowId) : null
      if (!flowName) {
        return []
      }
      const pageName = inboxNameById.get(target.inboxId)
      return [
        pageName
          ? `${pageName}${BROADCAST_NAME_SEPARATOR}${flowName}`
          : flowName,
      ]
    })
    return segments.length > 0
      ? segments
          .join(BROADCAST_NAME_TARGET_SEPARATOR)
          .slice(0, BROADCAST_NAME_MAX_LENGTH)
      : null
  }

  private async requireFlowName(
    workspaceId: string,
    flowId: string,
  ): Promise<string> {
    const flow = await db.query.flowModel.findFirst({
      where: { workspaceId, id: flowId },
      columns: { name: true },
    })

    if (!flow) {
      throw new BroadcastValidationException("Flow not found", "flowId")
    }
    return flow.name
  }

  private async requireTemplateName(input: {
    workspaceId: string
    channel: ChannelType
    selections: BroadcastTemplateSelection[]
  }): Promise<string> {
    const details = await this.resolveSelectedTemplates(input)
    if (details.length === 0 || details.length !== input.selections.length) {
      throw new BroadcastValidationException("Template not found", "templateId")
    }
    // A pending or rejected template is stored but must never be scheduled:
    // the send handler would fail every recipient of that page.
    if (details.some((detail) => detail.status !== APPROVED_TEMPLATE_STATUS)) {
      throw new BroadcastValidationException(
        "Template is not approved",
        "targets",
      )
    }
    this.assertPaymentRequestsMatchTemplates({
      channel: input.channel,
      selections: input.selections,
      details,
    })
    return this.joinTemplateNames(details)
  }

  /**
   * A WhatsApp payment request must match its template's payment buttons one
   * to one (a Pix payload for a Boleto button would only fail at send time,
   * once per recipient). Checked against the template rows already loaded for
   * the naming, so no extra query. Params that do not parse are left to the
   * other payload validators.
   */
  private assertPaymentRequestsMatchTemplates(input: {
    channel: ChannelType
    selections: BroadcastTemplateSelection[]
    details: BroadcastTemplateDetail[]
  }): void {
    if (input.channel !== "whatsapp") {
      return
    }
    for (const [position, selection] of input.selections.entries()) {
      // Absent params are an empty set: a template with payment buttons then
      // reports them as missing instead of failing once per recipient.
      const parsed = waTemplateParamsSchema.safeParse(
        selection.templateData ?? {},
      )
      if (!parsed.success) {
        continue
      }
      const components = input.details[position]?.components
      const mismatches = findPaymentRequestMismatches(
        parsed.data,
        Array.isArray(components) ? (components as TemplateComponent[]) : [],
      )
      if (mismatches.length > 0) {
        throw new BroadcastValidationException(
          "Payment request does not match the template's payment buttons",
          "templateId",
        )
      }
    }
  }

  async listForCalendar(input: {
    workspaceId: string
    from: Date
    to: Date
    status?: BroadcastStatus
    schedulesType?: BroadcastScheduleType
    name?: string
  }): Promise<BroadcastCalendarRow[]> {
    return await db.query.broadcastModel.findMany({
      where: {
        workspaceId: input.workspaceId,
        schedulesAt: { gte: input.from, lte: input.to },
        status: input.status,
        schedulesType: input.schedulesType,
        name: input.name ? { ilike: likeContains(input.name) } : undefined,
        deletedAt: { isNull: true },
        // A paused or ended series keeps its last `schedulesAt`, a time at
        // which nothing will run; only a live series is a calendar event.
        OR: [
          { schedulesType: { ne: broadcastScheduleTypes.enum.recurring } },
          { occurrenceAt: { isNotNull: true } },
          {
            status: {
              notIn: [
                broadcastStatuses.enum.cancelled,
                broadcastStatuses.enum.sent,
              ],
            },
          },
        ],
      },
      with: {
        flow: { columns: { id: true, name: true } },
        integrationWhatsapp: { columns: { id: true, name: true } },
        integrationMessenger: { columns: { id: true, name: true } },
        statusInbox: { columns: { id: true, name: true } },
        ...withBroadcastTargets,
      },
      orderBy: { schedulesAt: "asc" },
      limit: CALENDAR_LIST_LIMIT,
    })
  }

  private pruneAudienceContactFilter(input: BroadcastAudienceInput) {
    return pruneEmailPhoneFilterConditions(
      input.contactFilter,
      input.canViewEmailAndPhone !== false,
    )
  }

  /** Inbox and 24h-window scope, without the contact filter. */
  private buildAudienceScopeWhere(
    inboxIds: string[],
    input: BroadcastAudienceInput,
  ): SQL | undefined {
    return and(
      inArray(contactInboxModel.inboxId, inboxIds),
      this.buildDmRequirement(input),
      requiresRecentInteractionWindow(input.subaction)
        ? contactInboxInteractedWithin24hSQL()
        : undefined,
    )
  }

  /**
   * Non-SMTP channels require an existing DM unless their audience filter
   * explicitly selects contacts without one. SMTP opens one email thread per
   * recipient, so it is eligible without a DM.
   *
   * A query that already joins the DM (`buildDmConversationJoin`) passes how,
   * so the requirement reuses that join instead of probing the DM again.
   */
  private buildDmRequirement(
    input: BroadcastAudienceInput,
    dmJoin?: AudienceDmJoin,
  ): SQL | undefined {
    if (
      contactFilterUsesField(
        input.contactFilter,
        contactFilterFields.enum.lastInteraction,
      )
    ) {
      return
    }
    const isSmtp = eq(contactInboxModel.channel, "smtp")
    switch (dmJoin) {
      case "inner":
        return
      case "left":
        return or(isSmtp, isNotNull(conversationModel.id))
      default:
        return or(isSmtp, contactInboxHasDmSQL())
    }
  }

  private buildAudienceWhere(
    inboxIds: string[],
    input: BroadcastAudienceInput,
    dmJoin?: AudienceDmJoin,
  ): SQL | undefined {
    const contactFilter = this.pruneAudienceContactFilter(input)

    return and(
      inArray(contactInboxModel.inboxId, inboxIds),
      contactFilter
        ? buildContactInboxContactFilterSQL({
            contactIdColumn: contactInboxModel.contactId,
            workspaceId: input.workspaceId,
            contactFilter,
          })
        : undefined,
      this.buildDmRequirement(input, dmJoin),
      requiresRecentInteractionWindow(input.subaction)
        ? contactInboxInteractedWithin24hSQL()
        : undefined,
    )
  }

  private resolveInboxIds(input: BroadcastAudienceInput): Promise<string[]> {
    return inboxService.resolveBroadcastInboxIds({
      workspaceId: input.workspaceId,
      channels: input.channels,
      inboxIds: input.inboxIds,
      integrationWhatsappId: input.integrationWhatsappId,
      integrationMessengerId: input.integrationMessengerId,
    })
  }

  // The DM conversation is `sourceId IS NULL` on every channel — a non-null
  // sourceId is a comment thread, keyed by the post id. Mirrors
  // `findDMByContactIds` on the delivery side, so the count/preview and the
  // actual send agree on which conversation is the DM.
  private buildDmConversationJoin(): SQL | undefined {
    return and(
      eq(conversationModel.contactId, contactInboxModel.contactId),
      isNull(conversationModel.sourceId),
    )
  }

  /**
   * Member restricted to assigned conversations: the contact needs a direct
   * conversation (DM or email thread) assigned to them. An EXISTS, not a join,
   * so a contact with several assigned email threads is still counted and listed
   * once.
   */
  private buildAssignedConversationWhere(
    input: BroadcastAudienceInput,
  ): SQL | undefined {
    if (!input.restrictToAssignedUserId) {
      return
    }
    return sql`EXISTS (
      SELECT 1 FROM ${conversationModel}
      WHERE ${conversationModel.contactId} = ${contactInboxModel.contactId}
        AND ${conversationModel.workspaceId} = ${input.workspaceId}
        AND CASE
          WHEN ${contactInboxModel.channel} = 'smtp'
            THEN ${conversationModel.sourceId} LIKE 'email:%'
          ELSE ${conversationModel.sourceId} IS NULL
        END
        AND ${conversationModel.assignedUserId} = ${input.restrictToAssignedUserId}
    )`
  }

  async countAudience(
    input: BroadcastAudienceInput & { countMode?: CountMode },
  ): Promise<CountOutcome> {
    const inboxIds = await this.resolveInboxIds(input)
    if (inboxIds.length === 0) {
      return { total: 0, totalCountCapped: false }
    }

    const range = input.audienceRange ?? null
    const baseWhere = this.buildAudienceWhere(inboxIds, input)
    const assignedWhere = this.buildAssignedConversationWhere(input)
    const audienceWhere = assignedWhere
      ? and(baseWhere, assignedWhere)
      : baseWhere

    const buildScopedSelect = (client: DatabaseClient) =>
      client
        .select({ one: sql`1` })
        .from(contactInboxModel)
        .where(audienceWhere)

    const outcome = await countByMode({
      mode: input.countMode,
      exact: async (client) =>
        await client.$count(contactInboxModel, audienceWhere),
      bounded: async (cap, client) =>
        await countQueryCapped({
          cap,
          client,
          query: buildScopedSelect(client),
        }),
    })

    if (!outcome.totalCountCapped) {
      return {
        ...outcome,
        total: clampAudienceCountToRange(outcome.total, range),
      }
    }
    const clamped = clampCappedAudienceCount(
      { total: outcome.total, capped: true },
      range,
    )
    return {
      ...outcome,
      total: clamped.total,
      totalCountCapped: clamped.capped,
    }
  }

  async listAudiencePreview(
    input: BroadcastAudienceInput & {
      page?: number | null
      perPage?: number | null
    },
  ): Promise<BroadcastAudiencePreviewRow[]> {
    const inboxIds = await this.resolveInboxIds(input)
    if (inboxIds.length === 0) {
      return []
    }

    const page = Math.max(1, input.page ?? 1)
    const perPage = Math.min(
      MAX_PREVIEW_PER_PAGE,
      Math.max(1, input.perPage ?? DEFAULT_PREVIEW_PER_PAGE),
    )
    const window = resolveAudiencePageWindow({
      page,
      perPage,
      range: input.audienceRange ?? null,
    })
    if (!window) {
      return []
    }

    const rows = await db
      .select({
        contactId: contactModel.id,
        contactInboxId: contactInboxModel.id,
        firstName: contactModel.firstName,
        lastName: contactModel.lastName,
        fullName: contactModel.fullName,
        avatar: contactModel.avatar,
        createdAt: contactModel.createdAt,
        channel: contactInboxModel.channel,
        conversationId: conversationModel.id,
      })
      .from(contactInboxModel)
      .innerJoin(contactModel, eq(contactModel.id, contactInboxModel.contactId))
      .leftJoin(conversationModel, this.buildDmConversationJoin())
      .where(
        and(
          this.buildAudienceWhere(inboxIds, input, "left"),
          eq(contactModel.workspaceId, input.workspaceId),
          this.buildAssignedConversationWhere(input),
        ),
      )
      .orderBy(asc(contactInboxModel.id))
      .limit(window.limit)
      .offset(window.offset)

    return rows.map((row) => ({
      ...row,
      channel: row.channel as ChannelType,
    }))
  }

  // One loader per template-capable channel. Each owns its own tables and the
  // integration id it scopes by, so callers dispatch by channel without a
  // per-channel branch and adding a channel means adding one entry here.
  private readonly templateLoaders: Partial<
    Record<ChannelType, BroadcastTemplateLoader>
  > = {
    whatsapp: (lookup) => this.loadWhatsappTemplateDetail(lookup),
    messenger: (lookup) => this.loadMessengerTemplateDetail(lookup),
  }

  private loadTemplateDetails(
    channel: ChannelType,
    lookup: BroadcastTemplateLookup,
  ): Promise<BroadcastTemplateDetail[]> {
    const loadDetails = this.templateLoaders[channel]
    return loadDetails && lookup.templateIds.length > 0
      ? loadDetails(lookup)
      : Promise.resolve([])
  }

  private async loadWhatsappTemplateDetail(
    lookup: BroadcastTemplateLookup,
  ): Promise<BroadcastTemplateDetail[]> {
    const conditions = [
      inArray(whatsappMessageTemplateModel.id, lookup.templateIds),
      eq(integrationWhatsappModel.workspaceId, lookup.workspaceId),
    ]
    if (lookup.integrationWhatsappId) {
      conditions.push(
        eq(
          whatsappMessageTemplateModel.integrationWhatsappId,
          lookup.integrationWhatsappId,
        ),
      )
    }

    const templates = await db
      .select({
        id: whatsappMessageTemplateModel.id,
        name: whatsappMessageTemplateModel.name,
        language: whatsappMessageTemplateModel.language,
        category: whatsappMessageTemplateModel.category,
        status: whatsappMessageTemplateModel.status,
        components: whatsappMessageTemplateModel.components,
        inboxId: integrationWhatsappModel.inboxId,
        integrationName: integrationWhatsappModel.name,
      })
      .from(whatsappMessageTemplateModel)
      .innerJoin(
        integrationWhatsappModel,
        eq(
          integrationWhatsappModel.id,
          whatsappMessageTemplateModel.integrationWhatsappId,
        ),
      )
      .where(and(...conditions))
      .limit(lookup.templateIds.length)

    return templates.map((template) => ({ ...template, channel: "whatsapp" }))
  }

  private async loadMessengerTemplateDetail(
    lookup: BroadcastTemplateLookup,
  ): Promise<BroadcastTemplateDetail[]> {
    const conditions = [
      inArray(messengerMessageTemplateModel.id, lookup.templateIds),
      eq(integrationMessengerModel.workspaceId, lookup.workspaceId),
    ]
    if (lookup.integrationMessengerId) {
      conditions.push(
        eq(
          messengerMessageTemplateModel.integrationMessengerId,
          lookup.integrationMessengerId,
        ),
      )
    }

    const templates = await db
      .select({
        id: messengerMessageTemplateModel.id,
        name: messengerMessageTemplateModel.name,
        language: messengerMessageTemplateModel.language,
        category: messengerMessageTemplateModel.category,
        status: messengerMessageTemplateModel.status,
        parameterFormat: messengerMessageTemplateModel.parameterFormat,
        components: messengerMessageTemplateModel.components,
        inboxId: integrationMessengerModel.inboxId,
        integrationName: integrationMessengerModel.name,
      })
      .from(messengerMessageTemplateModel)
      .innerJoin(
        integrationMessengerModel,
        eq(
          integrationMessengerModel.id,
          messengerMessageTemplateModel.integrationMessengerId,
        ),
      )
      .where(and(...conditions))
      .limit(lookup.templateIds.length)

    return templates.map((template) => ({ ...template, channel: "messenger" }))
  }

  /**
   * The templates a broadcast sends, one per page, in target order — a
   * legacy single-page broadcast yields one element. Empty for flow sends.
   */
  async listTemplateDetails(input: {
    workspaceId: string
    broadcastId: string
  }): Promise<BroadcastTemplateDetail[]> {
    const broadcast = await db.query.broadcastModel.findFirst({
      where: {
        id: input.broadcastId,
        workspaceId: input.workspaceId,
        deletedAt: { isNull: true },
      },
      columns: {
        templateId: true,
        integrationWhatsappId: true,
        integrationMessengerId: true,
        channel: true,
      },
      with: { targets: { columns: { inboxId: true, templateId: true } } },
    })

    if (!broadcast) {
      return []
    }

    const selections = broadcastTemplateSelections({
      templateId: broadcast.templateId ?? undefined,
      integrationWhatsappId: broadcast.integrationWhatsappId ?? undefined,
      integrationMessengerId: broadcast.integrationMessengerId ?? undefined,
      targets: broadcast.targets.map((target) => ({
        inboxId: target.inboxId,
        templateId: target.templateId ?? undefined,
      })),
    })

    return this.resolveSelectedTemplates({
      workspaceId: input.workspaceId,
      channel: broadcast.channel as ChannelType,
      selections,
    })
  }

  /**
   * Loads every selected template in one query and pairs it back with its
   * selection. A selection pinned to a page (`inboxId`) only matches the
   * template of that page — a template picked for page A can never be sent
   * from page B. Legacy selections are scoped by their integration ids in
   * SQL. Returns fewer rows than selections when any is missing.
   */
  private async resolveSelectedTemplates(input: {
    workspaceId: string
    channel: ChannelType
    selections: BroadcastTemplateSelection[]
  }): Promise<BroadcastTemplateDetail[]> {
    const { selections } = input
    if (selections.length === 0) {
      return []
    }

    const details = await this.loadTemplateDetails(input.channel, {
      workspaceId: input.workspaceId,
      templateIds: Array.from(
        new Set(selections.map((selection) => selection.templateId)),
      ),
      integrationWhatsappId: selections[0].integrationWhatsappId,
      integrationMessengerId: selections[0].integrationMessengerId,
    })

    return selections.flatMap((selection) => {
      const detail = details.find(
        (candidate) =>
          candidate.id === selection.templateId &&
          (!selection.inboxId || candidate.inboxId === selection.inboxId),
      )
      return detail ? [detail] : []
    })
  }

  // Builds the stored broadcast name from the chosen templates, each prefixed
  // with its page name so broadcasts from different pages stay distinguishable
  // in the list ("Page A - promo / Page B - promo"). Returns null when any
  // selected template does not belong to the workspace/page, letting the
  // caller surface a "template not found" validation error.
  async resolveTemplateBroadcastName(input: {
    workspaceId: string
    channel: ChannelType
    selections: BroadcastTemplateSelection[]
  }): Promise<string | null> {
    const details = await this.resolveSelectedTemplates(input)
    if (details.length === 0 || details.length !== input.selections.length) {
      return null
    }
    return this.joinTemplateNames(details)
  }

  private joinTemplateNames(details: BroadcastTemplateDetail[]): string {
    return details
      .map((detail) =>
        detail.integrationName
          ? `${detail.integrationName}${BROADCAST_NAME_SEPARATOR}${detail.name}`
          : detail.name,
      )
      .join(BROADCAST_NAME_TARGET_SEPARATOR)
      .slice(0, BROADCAST_NAME_MAX_LENGTH)
  }

  async forEachAudienceChunk(
    input: BroadcastAudienceInput & { chunkSize?: number },
    onChunk: (rows: ContactInboxRow[]) => Promise<boolean | undefined>,
  ): Promise<void> {
    const inboxIds = await this.resolveInboxIds(input)
    if (inboxIds.length === 0) {
      return
    }

    const chunkSize = input.chunkSize ?? DEFAULT_CHUNK_SIZE
    const range = input.audienceRange ?? null

    const contactFilter = this.pruneAudienceContactFilter(input)
    if (contactFilter && contactFilter.conditions.length > 0) {
      await this.forEachFilteredAudienceChunk(
        {
          workspaceId: input.workspaceId,
          scopeWhere: this.buildAudienceScopeWhere(inboxIds, input),
          contactFilter,
          chunkSize,
          range,
        },
        onChunk,
      )
      return
    }

    const where = this.buildAudienceWhere(inboxIds, input)
    // Rows still to take inside the window; null = unbounded (no `end`, or
    // no range at all) — the limit is then always `chunkSize`, so the
    // null-range query is byte-identical to before this feature.
    let remaining = range?.size ?? null
    let isFirstQuery = true

    await chunkById<ContactInboxRow>(
      (lastId) => {
        const limit =
          remaining == null ? chunkSize : Math.min(chunkSize, remaining)
        const query = db
          .select()
          .from(contactInboxModel)
          .where(
            and(where, lastId ? gt(contactInboxModel.id, lastId) : undefined),
          )
          .orderBy(asc(contactInboxModel.id))
          .limit(limit)
        const withOffset =
          range && isFirstQuery ? query.offset(range.offset) : query
        isFirstQuery = false
        return withOffset
      },
      {
        chunkSize,
        // Only a range needs the remaining-tracking wrapper; without one
        // `onChunk` is passed straight through, byte-identical to before.
        callback: range
          ? async (rows) => {
              if (remaining == null) {
                return onChunk(rows)
              }
              remaining -= rows.length
              const shouldContinue = await onChunk(rows)
              return remaining <= 0 ? false : shouldContinue
            }
          : onChunk,
      },
    )
  }

  /**
   * Walks a contact-filtered audience in O(audience) instead of re-running the
   * whole filter for every chunk: keyset-scan `ContactInbox` by scope only, ask
   * the contact repository which contacts of each scan page match, and apply
   * the audience window over the matching rows in `ContactInbox.id` order.
   * Matching rows are re-chunked to `chunkSize`, so `onChunk` sees the same
   * contract as the unfiltered walk.
   */
  private async forEachFilteredAudienceChunk(
    scan: {
      workspaceId: string
      scopeWhere: SQL | undefined
      contactFilter: ContactFilterCriteriaInput
      chunkSize: number
      range: BroadcastAudienceInput["audienceRange"] | null
    },
    onChunk: (rows: ContactInboxRow[]) => Promise<boolean | undefined>,
  ): Promise<void> {
    const { range, chunkSize } = scan
    let toSkip = range?.offset ?? 0
    let remaining = range?.size ?? null
    if (remaining != null && remaining <= 0) {
      return
    }
    let buffer: ContactInboxRow[] = []
    let stopped = false

    const flush = async () => {
      if (buffer.length === 0) {
        return
      }
      const rows = buffer
      buffer = []
      if ((await onChunk(rows)) === false) {
        stopped = true
      }
    }

    await chunkById<ContactInboxRow>(
      (lastId) =>
        db
          .select()
          .from(contactInboxModel)
          .where(
            and(
              scan.scopeWhere,
              lastId ? gt(contactInboxModel.id, lastId) : undefined,
            ),
          )
          .orderBy(asc(contactInboxModel.id))
          .limit(AUDIENCE_SCAN_PAGE_SIZE),
      {
        chunkSize: AUDIENCE_SCAN_PAGE_SIZE,
        callback: async (page) => {
          const matchingIds = new Set(
            await contactRepository.findIdsMatchingFilter({
              workspaceId: scan.workspaceId,
              contactIds: Array.from(new Set(page.map((row) => row.contactId))),
              contactFilter: scan.contactFilter,
            }),
          )

          for (const row of page) {
            if (!matchingIds.has(row.contactId)) {
              continue
            }
            if (toSkip > 0) {
              toSkip -= 1
              continue
            }

            buffer.push(row)
            if (remaining != null) {
              remaining -= 1
            }
            const windowDone = remaining != null && remaining <= 0
            if (buffer.length >= chunkSize || windowDone) {
              await flush()
            }
            if (stopped || windowDone) {
              return false
            }
          }
          return true
        },
      },
    )

    await flush()
  }

  /**
   * Runs the resend existence/status guards up front so the caller can
   * safely read `contactFilter` for the restricted-field check before the resend write — a
   * foreign or soft-deleted id, or a broadcast that isn't sent/failed,
   * throws here instead of the caller processing a row it shouldn't see.
   * Private: the only caller is `resend` below, and a caller
   * with a pre-loaded row could otherwise bypass this guard entirely.
   */
  private async assertResendable(input: {
    workspaceId: string
    id: string
  }): Promise<BroadcastModel> {
    const broadcast = await findOrFail({
      table: broadcastModel,
      where: {
        id: input.id,
        workspaceId: input.workspaceId,
        deletedAt: { isNull: true },
      },
    })
    if (
      (broadcast.status !== "sent" && broadcast.status !== "failed") ||
      isRecurringTemplate(broadcast)
    ) {
      throw new ChatbotXException("Broadcast is not sent")
    }
    return broadcast
  }

  /**
   * Clones a `sent`/`failed` broadcast as a new immediately-scheduled one,
   * so the public API and the builder UI share one code path (invariant #9).
   * A caller without `canViewEmailAndPhone` is refused
   * (`BroadcastRestrictedFilterException`, 403 `broadcastRestrictedFilter`,
   * via `usesRestrictedFields`) when the source filter uses a restricted
   * field, instead of silently dropping it and widening the audience. Every
   * workspace-token caller has `canViewEmailAndPhone: true` (per plan
   * decision). The persisted filter still needs a minimal runtime
   * shape-check because `Broadcast.contactFilter` is an untyped jsonb column
   * (`unknown`, not `ContactFilterCriteriaInput`).
   * The transaction wraps the insert plus a copy of the source's per-page
   * `BroadcastTarget` rows, so a multi-page broadcast resends to the same
   * pages instead of falling back to the whole channel.
   */
  async resend(input: {
    workspaceId: string
    id: string
    canViewEmailAndPhone: boolean
  }): Promise<BroadcastModel> {
    const broadcast = await this.assertResendable({
      workspaceId: input.workspaceId,
      id: input.id,
    })

    const persisted = broadcast.contactFilter as unknown
    assertNoRestrictedContactFilter(
      persisted as ContactFilterCriteriaInput | null,
      input.canViewEmailAndPhone,
    )
    const contactFilter = isContactFilterShape(persisted)
      ? persisted
      : undefined

    const insert = async (
      tx: DatabaseClient,
      override?: { sendRatePerMinute: number },
    ) => {
      const inserted = await tx
        .insert(broadcastModel)
        .values(
          buildDerivedBroadcastValues(broadcast, {
            name: `${broadcast.name} (Resend)`,
            id: createId(),
            status: "scheduled",
            schedulesType: "now",
            schedulesAt: new Date(),
            contactFilter,
            ...override,
          }),
        )
        .returning()
        .then((result) => result[0])

      await this.copyTargets(tx, {
        sourceBroadcastId: broadcast.id,
        broadcastId: inserted.id,
      })

      return inserted
    }

    const restriction = broadcastPlanPolicyService.appliesToChannel(
      broadcast.channel,
    )
      ? broadcastPlanPolicyService.restrictionFor(
          await broadcastPlanPolicyService.resolveForWorkspace(
            input.workspaceId,
          ),
          broadcast.channel,
        )
      : null

    const newBroadcast = await db.transaction(async (tx) => {
      if (!restriction) {
        return await insert(tx)
      }
      return await this.activateWithinPlan(
        tx,
        {
          workspaceId: input.workspaceId,
          channel: broadcast.channel,
          restriction,
          sendRatePerMinute: broadcast.sendRatePerMinute,
        },
        async (override) => await insert(tx, override),
      )
    })

    await this.audit("launch", `launched a broadcast (#${newBroadcast.id})`)

    return newBroadcast
  }

  /** `enqueue-broadcast.ts`: scheduled broadcasts due to fan out into prepareBroadcast jobs. */
  async listDueScheduled(input: { dueAt: Date }): Promise<{ id: string }[]> {
    return await db.query.broadcastModel.findMany({
      where: {
        schedulesAt: { lte: input.dueAt },
        status: broadcastStatuses.enum.scheduled,
        deletedAt: { isNull: true },
      },
      columns: { id: true },
    })
  }

  /** `reconcile-broadcasts.ts`: sending broadcasts still awaiting handoff completion. */
  async listSendingAwaitingHandoff(): Promise<{ id: string }[]> {
    return await db.query.broadcastModel.findMany({
      where: {
        status: broadcastStatuses.enum.sending,
        handoffCompletedAt: { isNull: true },
        deletedAt: { isNull: true },
      },
      columns: { id: true },
    })
  }

  /** `prepare-broadcast.ts`: the full row for the broadcast this prepare run is dispatching. */
  async findScheduledForPrepare(input: {
    broadcastId: string
  }): Promise<
    (BroadcastModel & { targets: { inboxId: string }[] }) | undefined
  > {
    return await db.query.broadcastModel.findFirst({
      where: {
        id: input.broadcastId,
        status: broadcastStatuses.enum.scheduled,
        deletedAt: { isNull: true },
      },
      with: { targets: { columns: { inboxId: true } } },
    })
  }

  /**
   * `prepare-broadcast.ts`: false once the broadcast left the schedule this
   * prepare run started for (`moveToDraft` bumps `resumeCount`), so a stale
   * run stops writing recipients instead of leaving more to clean up.
   */
  async isStillPreparing(input: {
    broadcastId: string
    resumeCount: number
  }): Promise<boolean> {
    const row = await db.query.broadcastModel.findFirst({
      where: {
        id: input.broadcastId,
        status: broadcastStatuses.enum.scheduled,
        resumeCount: input.resumeCount,
        deletedAt: { isNull: true },
      },
      columns: { id: true },
    })
    return row !== undefined
  }

  /**
   * `prepare-broadcast.ts`: resolves the page a Messenger template belongs
   * to, scoped to the workspace via the nested `integrationMessenger`
   * relation filter — that nested filter IS the tenant scope, keep it
   * verbatim.
   */
  async resolveTemplateIntegrationMessengerId(input: {
    workspaceId: string
    templateId: string
  }): Promise<string | null> {
    const template = await db.query.messengerMessageTemplateModel.findFirst({
      where: {
        id: input.templateId,
        integrationMessenger: { workspaceId: input.workspaceId },
      },
      columns: { integrationMessengerId: true },
    })
    return template?.integrationMessengerId ?? null
  }

  /**
   * `prepare-broadcast.ts`: bulk-insert the resolved audience's recipient rows
   * and return how many were written. A contact reached through several
   * inboxes is one recipient per broadcast (`onConflictDoNothing`), so this is
   * the count to add up, not the length of the input.
   */
  async insertRecipients(input: {
    recipients: {
      broadcastId: string
      contactId: string
      contactInboxId: string
      conversationId: string
    }[]
  }): Promise<number> {
    if (input.recipients.length === 0) {
      return 0
    }
    const result = await db
      .insert(contactsOnBroadcastsModel)
      .values(input.recipients)
      .onConflictDoNothing()
    return result.rowCount ?? 0
  }

  /** `prepare-broadcast.ts`: how many recipients the broadcast already holds. */
  async countRecipients(input: { broadcastId: string }): Promise<number> {
    return await broadcastRepository.countAudience(input.broadcastId)
  }

  /**
   * `prepare-broadcast.ts`: the CAS promotion out of `scheduled` once the
   * audience has been built. `eq(resumeCount, promotionEpoch)` is the only
   * guard against a stale prepare run (behind a moveToDraft → re-schedule
   * round-trip) wrongly promoting a newer schedule's row — never drop it.
   */
  async promoteAfterPrepare(input: {
    broadcastId: string
    status: BroadcastStatus
    contactCount: number
    promotionEpoch: number
  }): Promise<boolean> {
    const rows = await db
      .update(broadcastModel)
      .set({
        status: input.status,
        contactCount: input.contactCount,
      })
      .where(
        and(
          eq(broadcastModel.id, input.broadcastId),
          eq(broadcastModel.status, broadcastStatuses.enum.scheduled),
          isNull(broadcastModel.deletedAt),
          eq(broadcastModel.resumeCount, input.promotionEpoch),
        ),
      )
      .returning({ id: broadcastModel.id })
    return rows.length > 0
  }

  /**
   * `process-broadcast-contacts.ts`: every `sending` row for one broadcast —
   * returns an array (the handler checks `.length === 0`), distinct from
   * `findSendableBroadcast` which returns a single `{id}` row.
   */
  async listSendableById(input: {
    broadcastId: string
  }): Promise<BroadcastForSend[]> {
    return await db.query.broadcastModel.findMany({
      where: {
        id: input.broadcastId,
        status: broadcastStatuses.enum.sending,
        deletedAt: { isNull: true },
      },
      with: {
        targets: {
          columns: {
            inboxId: true,
            flowId: true,
            templateId: true,
            templateData: true,
          },
        },
      },
    })
  }

  /**
   * `process-broadcast-contacts.ts`: SET NX PX (TTL `BROADCAST_DISPATCH_WINDOW_MS`).
   * `true` when this run may hand off a batch; `false` while the previous
   * batch's lease is still live, so the caller must wait for the next tick.
   * A Redis failure fails open (`true`, logged) rather than stalling the
   * broadcast — today's behaviour for every other Redis-backed guard here.
   */
  async claimDispatchWindow(input: { broadcastId: string }): Promise<boolean> {
    try {
      return await casStore.setIfAbsent(
        `broadcast:${input.broadcastId}:dispatch-window`,
        true,
        BROADCAST_DISPATCH_WINDOW_MS,
      )
    } catch (error) {
      logger.error(
        { err: error, broadcastId: input.broadcastId },
        "Failed to claim broadcast dispatch window lease",
      )
      return true
    }
  }

  /**
   * The connected inboxes a sending broadcast delivers through, resolved like
   * its audience (its target pages, or the inboxes of its channel), each with
   * its channel: an omnichannel broadcast spans channels, so one query reads
   * them. A disconnected inbox cannot send, so it is no lane (its pending
   * recipients are settled by the planner's stray read); `resolvedInboxCount`
   * counts the target inboxes before that filter.
   */
  async listSendInboxes(
    broadcast: BroadcastForSend,
  ): Promise<BroadcastSendInboxes> {
    const channel = channelTypes.safeParse(broadcast.channel)
    const inboxIds = await inboxService.resolveBroadcastInboxIds({
      workspaceId: broadcast.workspaceId,
      channels: channel.success ? [channel.data] : [],
      inboxIds: resolveBroadcastTargetInboxIds(broadcast),
      integrationWhatsappId: broadcast.integrationWhatsappId,
      integrationMessengerId: broadcast.integrationMessengerId,
    })
    if (inboxIds.length === 0) {
      return { inboxes: [], resolvedInboxCount: 0 }
    }
    const connectedInboxes = await db.query.inboxModel.findMany({
      where: {
        workspaceId: broadcast.workspaceId,
        id: { in: inboxIds },
        status: inboxStatuses.enum.connected,
      },
      columns: { id: true, channel: true },
    })
    return {
      inboxes: connectedInboxes.flatMap((inbox) => {
        const inboxChannel = channelTypes.safeParse(inbox.channel)
        return inboxChannel.success
          ? [{ inboxId: inbox.id, channel: inboxChannel.data }]
          : []
      }),
      resolvedInboxCount: inboxIds.length,
    }
  }

  /** `process-broadcast-contacts.ts`: the next page of unsent, unfailed recipients. */
  async listPendingRecipients(input: {
    broadcastId: string
    limit: number
    /** Only this inbox's recipients (the per-inbox share of a batch). */
    inboxId?: string
    /** Continue after this row of an earlier read in the same minute. */
    afterContactInboxId?: string
    /**
     * Cancels the read after this many ms (it then throws, see
     * `isStatementTimeoutError`): for a scoped read that may have to scan far
     * to find nothing.
     */
    statementTimeoutMs?: number
  }): Promise<BroadcastRecipientForSend[]> {
    return (await runWithStatementTimeout(
      db,
      input.statementTimeoutMs === undefined
        ? undefined
        : `${input.statementTimeoutMs}ms`,
      (executor) => this.findPendingRecipients(executor, input),
    )) as BroadcastRecipientForSend[]
  }

  /**
   * The inboxes of the first `limit` pending recipients, in the order
   * `listPendingRecipients` reads them: the inboxes known to hold recipients.
   * `isComplete` is true when fewer than `limit` rows came back: the head is
   * then every pending recipient, so an inbox not in it holds none. Only inbox
   * ids are read (the unsent index, then each contact inbox by key).
   */
  async listHeadPendingInboxes(input: {
    broadcastId: string
    limit: number
  }): Promise<PendingHeadInboxes> {
    const head = db
      .select({ contactInboxId: contactsOnBroadcastsModel.contactInboxId })
      .from(contactsOnBroadcastsModel)
      .where(
        and(
          eq(contactsOnBroadcastsModel.broadcastId, input.broadcastId),
          eq(contactsOnBroadcastsModel.sent, false),
          isNull(contactsOnBroadcastsModel.failedAt),
        ),
      )
      .orderBy(asc(contactsOnBroadcastsModel.contactInboxId))
      .limit(input.limit)
      .as("head")
    const rows = await db
      .select({ inboxId: contactInboxModel.inboxId })
      .from(head)
      .innerJoin(
        contactInboxModel,
        eq(head.contactInboxId, contactInboxModel.id),
      )
    return {
      inboxIds: [...new Set(rows.map((row) => row.inboxId))],
      isComplete: rows.length < input.limit,
    }
  }

  private findPendingRecipients(
    executor: Pick<typeof db, "query">,
    input: {
      broadcastId: string
      limit: number
      inboxId?: string
      afterContactInboxId?: string
    },
  ) {
    return executor.query.contactsOnBroadcastsModel.findMany({
      where: {
        broadcastId: input.broadcastId,
        sent: false,
        failedAt: { isNull: true },
        ...(input.inboxId ? { contactInbox: { inboxId: input.inboxId } } : {}),
        ...(input.afterContactInboxId
          ? { contactInboxId: { gt: input.afterContactInboxId } }
          : {}),
      },
      with: {
        conversation: true,
        contactInbox: true,
        contact: { columns: { smsOptIn: true } },
      },
      orderBy: { contactInboxId: "asc" },
      limit: input.limit,
    })
  }

  /**
   * A send dropped before it reached the channel (e.g. by the bot-message
   * quota), for a recipient that has no outcome yet: failed with `reason`
   * while its broadcast may still send, re-armed for Resume while it is
   * stopped. A recipient that already has an outcome is left as it is, so a
   * replayed job can never re-target a delivered recipient. Each UPDATE is
   * conditional on the broadcast's status, and the two statuses are disjoint.
   */
  async releaseDroppedRecipient(input: {
    broadcastId: string
    contactId: string
    reason: string
  }): Promise<void> {
    const sendableStatuses = sql.join(
      broadcastSendableStatuses.options.map((status) => sql`${status}`),
      sql`, `,
    )
    const unresolvedRecipient = and(
      eq(contactsOnBroadcastsModel.broadcastId, input.broadcastId),
      eq(contactsOnBroadcastsModel.contactId, input.contactId),
      isNull(contactsOnBroadcastsModel.deliveredAt),
      isNull(contactsOnBroadcastsModel.failedAt),
    )

    await db
      .update(contactsOnBroadcastsModel)
      .set({
        failedAt: sql`CURRENT_TIMESTAMP`,
        errorContent: input.reason,
      })
      .where(
        and(
          unresolvedRecipient,
          sql`EXISTS (SELECT 1 FROM "Broadcast" b WHERE b.id = ${input.broadcastId} AND b."deletedAt" IS NULL AND b.status IN (${sendableStatuses}))`,
        ),
      )
    await db
      .update(contactsOnBroadcastsModel)
      .set({ sent: false })
      .where(
        and(
          unresolvedRecipient,
          sql`EXISTS (SELECT 1 FROM "Broadcast" b WHERE b.id = ${input.broadcastId} AND b."deletedAt" IS NULL AND b.status = ${broadcastStatuses.enum.cancelled})`,
        ),
      )
  }

  /** `process-broadcast-contacts.ts`: marks one recipient failed with a reason. */
  async markContactFailed(input: {
    broadcastId: string
    contactId: string
    reason: string
  }): Promise<void> {
    await db
      .update(contactsOnBroadcastsModel)
      .set({
        failedAt: sql`CURRENT_TIMESTAMP`,
        errorContent: input.reason,
      })
      .where(
        and(
          eq(contactsOnBroadcastsModel.broadcastId, input.broadcastId),
          eq(contactsOnBroadcastsModel.contactId, input.contactId),
        ),
      )
  }

  /** Existing rows only (any channel); soft-deleted broadcasts are excluded. */
  async listLabelsByIds(input: {
    workspaceId: string
    ids: string[]
  }): Promise<IdLabel[]> {
    return await selectLabelsByIds(broadcastModel, {
      ...input,
      where: isNull(broadcastModel.deletedAt),
    })
  }
}

export const broadcastService = new BroadcastService()

export type BroadcastForSend = Awaited<
  ReturnType<(typeof db.query.broadcastModel)["findMany"]>
>[number]

/** An inbox a broadcast sends through and the channel its pacing policy is keyed by. */
export type BroadcastSendInbox = {
  inboxId: string
  channel: ChannelType
}

/** The connected inboxes a broadcast sends through, and how many inboxes it targets in all. */
export type BroadcastSendInboxes = {
  inboxes: BroadcastSendInbox[]
  resolvedInboxCount: number
}

/** The inboxes of a broadcast's head of pending recipients, see `listHeadPendingInboxes`. */
export type PendingHeadInboxes = { inboxIds: string[]; isComplete: boolean }

/** A recipient row of one broadcast: by contact, or by contact inbox. */
type RecipientKey = { contactId: string } | { contactInboxId: string }

export type BroadcastRecipientForSend = Awaited<
  ReturnType<(typeof db.query.contactsOnBroadcastsModel)["findMany"]>
>[number] & {
  conversation?: ConversationModel | null
  contactInbox?: ContactInboxRow | null
  /** Consent only: the SMS dispatch rule reads it. */
  contact?: { smsOptIn: boolean } | null
}
