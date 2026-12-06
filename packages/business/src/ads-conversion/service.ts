import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  type AdsLeaseRef,
  adsConversionEventRepository,
  adsConversionRuleRepository,
  contactInboxRepository,
  type FindWorkspaceEventInput,
  triggerRepository,
} from "@chatbotx.io/database/repositories"
import type { AdsConversionChannel } from "@chatbotx.io/database/schema"
import type {
  AdsConversionEventModel,
  AdsConversionRuleModel,
} from "@chatbotx.io/database/types"
import { BaseService } from "../base.service"
import { ChatbotXException } from "../errors"
import { formatUtcDay } from "../lib/date"
import { mapWhatsappAutomaticEventPayload } from "./automatic-event"
import {
  ADS_INTEGRATION_FK_BY_CHANNEL,
  isAdsEligibleChannel,
  perChannelIntegrationIds,
} from "./channel-fields"
import { recordContactInfoOccurrences } from "./contact-info-evaluator"
import {
  getCapiDeliverySummary,
  getCtwaFunnel,
  getCtwaFunnelTimeseries,
} from "./ctwa-analytics"
import { AdsConversionRuleError } from "./errors"
import {
  findWorkspaceEventOrFail,
  listAllChannelExportRows,
  listExportRows,
  listRetargetContacts,
  resolveRetargetSource,
} from "./event-reads"
import { adsConversionEventTypeConfig } from "./event-type-config"
import {
  hasEnabledTriggerRule,
  invalidateHasTriggerRuleCache,
} from "./has-trigger-rule-cache"
import { recordOrderOccurrences } from "./order-status-evaluator"
import {
  batchCreate,
  suggestRulesForDestination,
  suggestRulesForDestinations,
} from "./rule-batch"
import { resolveRuleColumns } from "./rule-destination"
import { ruleTriggerKey } from "./rule-equivalence"
import {
  matchingRules,
  type OccurrenceSubject,
  recordRuleOccurrences,
} from "./rule-occurrences"
import {
  type DuplicateWarning,
  duplicateTriggerEvents,
} from "./rule-suggestions"
import {
  assertIntegrationConsistency,
  assertIntegrationOwnership,
  assertTemplatesBelongToDestination,
  parseTrigger,
} from "./rule-validation"
import {
  editorColumns,
  type RuleEditor,
  toInsertValues,
  toUpdateValues,
} from "./rule-values"
import {
  adsConversionRuleAnyTriggerSchema,
  type CreateAdsConversionRuleInput,
  createAdsConversionRuleInput,
  type EvaluateConversionTriggerInput,
  evaluateConversionTriggerInput,
  type IngestAutomaticAdsConversionEventInput,
  ingestAutomaticAdsConversionEventInput,
  type ListAdsConversionRulesInput,
  listAdsConversionRulesInput,
  type RemoveAdsConversionRuleInput,
  removeAdsConversionRuleInput,
  type ToggleAdsConversionRuleInput,
  toggleAdsConversionRuleInput,
  type UpdateAdsConversionRuleInput,
  updateAdsConversionRuleInput,
} from "./schema"
import {
  enqueuePendingConversionEvents,
  withMetaAttributedTouch,
} from "./shared"

const ruleNotFound = () =>
  new ChatbotXException("Ads conversion rule not found", "notFound", 404)

class AdsConversionService extends BaseService {
  // The fields below only alias free functions. They stay because the builder's public
  // routes and many suites mock `adsConversionService.<name>`; moving a caller to the
  // function means changing its mock with it.
  /** Auto send for the `orderStatus` trigger, inside the transaction of the order event. */
  recordOrderOccurrences = recordOrderOccurrences

  /** Queues the sends of rows an order transaction stored, once it committed (the pending redrive covers a failure). */
  enqueuePendingConversionEvents = enqueuePendingConversionEvents

  /** Auto send for the `contactInfoProvided` trigger, inside the contact write's transaction. */
  recordContactInfoOccurrences = recordContactInfoOccurrences

  getCtwaFunnel = getCtwaFunnel

  getCtwaFunnelTimeseries = getCtwaFunnelTimeseries

  getCapiDeliverySummary = getCapiDeliverySummary

  listExportRows = listExportRows

  findWorkspaceEventOrFail = findWorkspaceEventOrFail

  listAllChannelExportRows = listAllChannelExportRows

  resolveRetargetSource = resolveRetargetSource

  listRetargetContacts = listRetargetContacts

  batchCreate = batchCreate

  suggestRulesForDestination = suggestRulesForDestination

  suggestRulesForDestinations = suggestRulesForDestinations

  list(
    input: ListAdsConversionRulesInput,
    tx?: DatabaseClient,
  ): Promise<AdsConversionRuleModel[]> {
    const parsed = listAdsConversionRulesInput.parse(input)
    return adsConversionRuleRepository.listByWorkspace(
      parsed.workspaceId,
      { channel: parsed.channel },
      tx,
    )
  }

  /**
   * Single-rule read, workspace-scoped. `removeAdsConversionRuleInput`'s
   * `{ id, workspaceId }` shape is reused rather than adding a near-duplicate
   * schema — every field it validates (both bigint-string ids) is exactly
   * what this lookup needs. Not a repository call from the handler layer: a
   * `GET` by id owns the not-found contract (same message as
   * `update`/`toggleEnabled`/`remove`), which makes it business logic, not a
   * pure read (`.agents/rules/data-access.md`).
   */
  async findOrFail(
    input: RemoveAdsConversionRuleInput,
    tx?: DatabaseClient,
  ): Promise<AdsConversionRuleModel> {
    const parsed = removeAdsConversionRuleInput.parse(input)
    const rule = await adsConversionRuleRepository.findWorkspaceRule(parsed, tx)
    if (!rule) {
      throw ruleNotFound()
    }
    return rule
  }

  async create(
    input: CreateAdsConversionRuleInput,
    tx?: DatabaseClient,
    editor?: RuleEditor,
  ): Promise<AdsConversionRuleModel> {
    const parsed = createAdsConversionRuleInput.parse(input)
    const values = toInsertValues(parsed, editor)
    assertIntegrationConsistency(values)
    await assertIntegrationOwnership(values, tx)
    await assertTemplatesBelongToDestination(
      { ...values, trigger: parsed.trigger },
      tx,
    )

    const created = await adsConversionRuleRepository.create(values, tx)
    await invalidateHasTriggerRuleCache(parsed.workspaceId)
    return created
  }

  async update(
    input: UpdateAdsConversionRuleInput,
    tx?: DatabaseClient,
    editor?: RuleEditor,
  ): Promise<AdsConversionRuleModel> {
    const parsed = updateAdsConversionRuleInput.parse(input)
    const existing = await adsConversionRuleRepository.findWorkspaceRule(
      { id: parsed.id, workspaceId: parsed.workspaceId },
      tx,
    )
    if (!existing) {
      throw ruleNotFound()
    }

    const merged = {
      channel: parsed.channel ?? existing.channel,
      integrationWhatsappId:
        parsed.integrationWhatsappId === undefined
          ? existing.integrationWhatsappId
          : parsed.integrationWhatsappId,
      integrationFacebookAdsId:
        parsed.integrationFacebookAdsId === undefined
          ? existing.integrationFacebookAdsId
          : parsed.integrationFacebookAdsId,
      // The messenger and instagram validators check these two, so `merged` carries them.
      integrationMessengerId:
        parsed.integrationMessengerId === undefined
          ? existing.integrationMessengerId
          : parsed.integrationMessengerId,
      integrationInstagramId:
        parsed.integrationInstagramId === undefined
          ? existing.integrationInstagramId
          : parsed.integrationInstagramId,
    }
    assertIntegrationConsistency(merged)
    await assertIntegrationOwnership(
      { ...merged, workspaceId: parsed.workspaceId },
      tx,
    )
    // Before the template check: it refuses a trigger the channel does not support.
    const values = {
      ...toUpdateValues(parsed, existing, merged.channel),
      ...(editor && editorColumns(editor)),
    }
    // Only an edit that changes the trigger or the destination is checked: a rule
    // whose template was deleted later stays editable (rename, value, toggle).
    if (
      parsed.trigger !== undefined ||
      merged.channel !== existing.channel ||
      Object.values(ADS_INTEGRATION_FK_BY_CHANNEL).some(
        (column) => merged[column] !== existing[column],
      )
    ) {
      await assertTemplatesBelongToDestination(
        {
          ...merged,
          trigger: parseTrigger(parsed.trigger ?? existing.trigger),
        },
        tx,
      )
    }

    const updated = await adsConversionRuleRepository.update(
      {
        id: parsed.id,
        workspaceId: parsed.workspaceId,
        // `updatedById` rides in the same statement as the compare-and-swap, so
        // it is only written when the update succeeds.
        values,
        expectedUpdatedAt: parsed.expectedUpdatedAt,
      },
      tx,
    )
    if (!updated) {
      throw await this.explainRefusedEdit(parsed, tx)
    }

    await invalidateHasTriggerRuleCache(parsed.workspaceId)
    return updated
  }

  async toggleEnabled(
    input: ToggleAdsConversionRuleInput,
    tx?: DatabaseClient,
    editor?: RuleEditor,
  ): Promise<AdsConversionRuleModel> {
    const parsed = toggleAdsConversionRuleInput.parse(input)
    const updated = await adsConversionRuleRepository.update(
      {
        id: parsed.id,
        workspaceId: parsed.workspaceId,
        values: {
          enabled: parsed.enabled,
          ...(editor && editorColumns(editor)),
        },
        expectedUpdatedAt: parsed.expectedUpdatedAt,
      },
      tx,
    )
    if (!updated) {
      throw await this.explainRefusedEdit(parsed, tx)
    }

    await invalidateHasTriggerRuleCache(parsed.workspaceId)
    return updated
  }

  /**
   * Why a compare-and-swap edit changed nothing: the rule is gone (404) or it
   * changed since the caller read it (409). A scoped existence check tells them
   * apart; without `expectedUpdatedAt` the only cause is a vanished rule.
   */
  private async explainRefusedEdit(
    input: { id: string; workspaceId: string; expectedUpdatedAt?: Date },
    tx?: DatabaseClient,
  ): Promise<ChatbotXException> {
    if (!input.expectedUpdatedAt) {
      return ruleNotFound()
    }
    const stillThere = await adsConversionRuleRepository.findWorkspaceRule(
      { id: input.id, workspaceId: input.workspaceId },
      tx,
    )
    return stillThere
      ? new AdsConversionRuleError("ruleVersionConflict")
      : ruleNotFound()
  }

  async remove(
    input: RemoveAdsConversionRuleInput,
    tx?: DatabaseClient,
  ): Promise<void> {
    const parsed = removeAdsConversionRuleInput.parse(input)
    const deleted = await adsConversionRuleRepository.delete(parsed, tx)
    if (!deleted) {
      throw ruleNotFound()
    }
    await invalidateHasTriggerRuleCache(parsed.workspaceId)
  }

  /** A rule with what it duplicates right now. */
  async withDuplicateWarnings(rule: AdsConversionRuleModel) {
    return {
      ...rule,
      duplicateWarnings: await this.findDuplicateWarnings(rule),
    }
  }

  /**
   * Creates a rule from the request the public route and the Conversions page
   * share: `destinationKey` (or `channel` with the integration ids) names where it
   * reports, and the saved rule comes back with what it duplicates.
   */
  async createFromRequest(input: {
    workspaceId: string
    editor: RuleEditor
    request: Omit<CreateAdsConversionRuleInput, "workspaceId" | "channel"> & {
      channel?: AdsConversionChannel
      destinationKey?: string
    }
  }) {
    const { destinationKey, channel, ...rule } = input.request
    const created = await this.create(
      {
        ...rule,
        ...(await resolveRuleColumns({
          workspaceId: input.workspaceId,
          destinationKey,
          channel,
        })),
        workspaceId: input.workspaceId,
      },
      undefined,
      input.editor,
    )
    return await this.withDuplicateWarnings(created)
  }

  /** `ads.updateRule`, its deprecated PUT twin and the browser's update: one behavior. */
  async updateFromRequest(input: {
    workspaceId: string
    editor: RuleEditor
    request: Omit<UpdateAdsConversionRuleInput, "workspaceId"> & {
      destinationKey?: string
    }
  }) {
    const { destinationKey, ...rule } = input.request
    const updated = await this.update(
      {
        ...rule,
        ...(destinationKey
          ? await resolveRuleColumns({
              workspaceId: input.workspaceId,
              destinationKey,
            })
          : {}),
        workspaceId: input.workspaceId,
      },
      undefined,
      input.editor,
    )
    return await this.withDuplicateWarnings(updated)
  }

  /** One event of the workspace as the public routes return it: a send in progress (`sending`, the worker's lease) is still `pending` to callers. */
  async findWorkspaceEventForPublic(
    input: Parameters<typeof findWorkspaceEventOrFail>[0],
  ) {
    const event = await findWorkspaceEventOrFail(input)
    return {
      ...event,
      capiStatus: event.capiStatus === "sending" ? "pending" : event.capiStatus,
    }
  }

  /**
   * What a saved rule duplicates, so the editor can warn before the seller sends
   * every conversion twice: another rule of the same destination that fires on
   * the same thing for the same event, and active triggers that already send the
   * event through a `sendMetaCapiEvent` action. A warning never blocks anything.
   */
  async findDuplicateWarnings(
    rule: AdsConversionRuleModel,
    tx?: DatabaseClient,
  ): Promise<DuplicateWarning[]> {
    const { channel } = rule
    if (!isAdsEligibleChannel(channel)) {
      return []
    }
    const integrationId = rule[ADS_INTEGRATION_FK_BY_CHANNEL[channel]]
    if (!integrationId) {
      return []
    }
    const [siblings, triggers] = await Promise.all([
      adsConversionRuleRepository.listByWorkspace(
        rule.workspaceId,
        { channel, ...perChannelIntegrationIds(channel, integrationId) },
        tx,
      ),
      triggerRepository.listActiveSendingMetaCapiEvent(
        {
          workspaceId: rule.workspaceId,
          metaEventName:
            adsConversionEventTypeConfig[rule.eventType].metaEventName,
          events: duplicateTriggerEvents(parseTrigger(rule.trigger)),
        },
        tx,
      ),
    ])
    const key = ruleTriggerKey(rule)
    return [
      ...siblings
        .filter(
          (other) => other.id !== rule.id && ruleTriggerKey(other) === key,
        )
        .map((other) => ({ kind: "sameRule" as const, ruleId: other.id })),
      ...triggers.map((trigger) => ({
        kind: "triggerAction" as const,
        triggerId: trigger.id,
        triggerName: trigger.name,
      })),
    ]
  }

  /**
   * WhatsApp-only, deliberately: the "automatic" Conversions-API-forwarded event pipeline
   * (`LeadSubmitted`/`Purchase` webhooks WhatsApp sends us) has no
   * Messenger/Instagram equivalent — Meta does not emit an automatic-event
   * webhook for CTM/CTID, so those channels only ever produce `source:
   * "rule"` events via `evaluateConversionTrigger`/`evaluateTemplateSent`.
   */
  async ingestAutomaticEvent(
    input: IngestAutomaticAdsConversionEventInput,
    tx?: DatabaseClient,
  ): Promise<AdsConversionEventModel | null> {
    const parsed = ingestAutomaticAdsConversionEventInput.parse(input)
    const mapped = mapWhatsappAutomaticEventPayload(parsed)
    const attribution =
      await adsConversionEventRepository.findAttributionByCtwaClid(
        {
          workspaceId: parsed.workspaceId,
          integrationWhatsappId: parsed.integrationWhatsappId,
          ctwaClid: parsed.payload.ctwa_clid,
        },
        tx,
      )

    return adsConversionEventRepository.insertIgnoreDuplicate(
      await withMetaAttributedTouch(
        {
          ...mapped,
          contactInboxId: attribution?.id ?? null,
          adId: attribution?.referral?.adId ?? null,
        },
        tx,
      ),
      tx,
    )
  }

  /**
   * Auto send for the tag, keyword, reply and template triggers, inside the
   * transaction of the write that made the occurrence happen. See
   * `recordRuleOccurrences`.
   */
  recordRuleOccurrences = recordRuleOccurrences

  /**
   * Stores the occurrences of a source that has no transaction of its own to
   * join (a keyword match, a delivered template), in one transaction, then
   * queues the sends once it committed. A workspace with no enabled rule
   * listening costs one cached gate read and no transaction.
   */
  async recordRuleOccurrencesNow(input: {
    workspaceId: string
    subjects: OccurrenceSubject[]
  }): Promise<void> {
    const triggerTypes = new Set(
      input.subjects.map((subject) => subject.occurrence.type),
    )
    let isListening = false
    for (const triggerType of triggerTypes) {
      isListening ||= await hasEnabledTriggerRule({
        workspaceId: input.workspaceId,
        triggerType,
      })
    }
    if (isListening) {
      await this.storeOccurrencesNow(input)
    }
  }

  private async storeOccurrencesNow(
    input: Parameters<typeof recordRuleOccurrences>[1],
  ): Promise<void> {
    const stored = await db.transaction((tx) =>
      recordRuleOccurrences(tx, input),
    )
    await enqueuePendingConversionEvents(stored)
  }

  /**
   * Stores the `contactReplied` occurrence of an inbound message once the job
   * has finished everything else it does for it, so a failure here retries only
   * this idempotent store (the message id keys it). "First reply" is read off
   * the message itself through `hasEarlierReply` (never off the contact's
   * running timestamps, which the first attempt already advanced), and only
   * when an enabled rule listens to the first reply alone.
   */
  async recordReplyOccurrence(input: {
    workspaceId: string
    contactId: string
    contactInboxId: string
    message: { id: string; createdAt: Date }
    /** A comment is never a first reply (see below). */
    isComment: boolean
    hasEarlierReply: () => Promise<boolean>
  }): Promise<void> {
    const { workspaceId, message } = input
    if (
      !(await hasEnabledTriggerRule({
        workspaceId,
        triggerType: "contactReplied",
      }))
    ) {
      return
    }
    const rules = await adsConversionRuleRepository.listEnabledByTriggerType({
      workspaceId,
      triggerType: "contactReplied",
    })
    const isFirstReplyNeeded = rules.some((rule) => {
      const trigger = adsConversionRuleAnyTriggerSchema.safeParse(rule.trigger)
      return (
        trigger.success &&
        trigger.data.type === "contactReplied" &&
        trigger.data.firstReplyOnly
      )
    })
    // A comment is never a first reply: a contact who only comments never has
    // an incoming direct message, so judging comments against earlier direct
    // messages would call every comment first, and the once-per-chat key that
    // would absorb them is pruned with the working table. A direct message is
    // judged only against earlier direct messages, so a contact's first DM
    // after commenting is still their first reply.
    const isFirstReply =
      isFirstReplyNeeded && !input.isComment
        ? !(await input.hasEarlierReply())
        : false
    const subject: OccurrenceSubject = {
      contactId: input.contactId,
      contactInboxId: input.contactInboxId,
      occurredAt: message.createdAt,
      occurrenceId: message.id,
      occurrence: { type: "contactReplied", isFirstReply },
    }
    // Most messages are not a first reply: when only first-reply rules listen, no
    // transaction is opened for them.
    if (matchingRules(rules, subject.occurrence).length === 0) {
      return
    }
    await this.storeOccurrencesNow({
      workspaceId,
      subjects: [subject],
      knownRulesByType: new Map([["contactReplied", rules]]),
    })
  }

  /**
   * The consumer of `evaluateConversionTrigger` jobs enqueued by releases that
   * detected these occurrences after the fact. Nothing enqueues them any more;
   * this only drains jobs still queued at deploy. A job carries no occurrence
   * id, so it keeps the original once-per-chat-per-day identity whatever the
   * rule's frequency.
   */
  async evaluateConversionTrigger(
    input: EvaluateConversionTriggerInput,
  ): Promise<AdsConversionEventModel[]> {
    const parsed = evaluateConversionTriggerInput.parse(input)
    const contactInbox = await contactInboxRepository.findFullByIdForWorkspace({
      id: parsed.contactInboxId,
      workspaceId: parsed.workspaceId,
    })
    if (!contactInbox) {
      return []
    }
    const occurredAt = new Date()
    const stored = await db.transaction((tx) =>
      recordRuleOccurrences(tx, {
        workspaceId: parsed.workspaceId,
        subjects: [
          {
            contactId: contactInbox.contactId,
            contactInboxId: contactInbox.id,
            occurredAt,
            occurrenceId: `queued-${formatUtcDay(occurredAt)}`,
            occurrence: parsed.occurrence,
          },
        ],
      }),
    )
    await enqueuePendingConversionEvents(stored)
    return stored
  }

  findWorkspaceEvent(input: FindWorkspaceEventInput, tx?: DatabaseClient) {
    return adsConversionEventRepository.findWorkspaceEvent(input, tx)
  }

  /**
   * The send lease (the same shape as `MetaCapiEvent`'s): `pending` to `sending`
   * under `claimToken`, so exactly one job sends an event. Null when another job
   * holds it or it already ended. Every later write of the send is fenced by the token.
   */
  claimForSending(input: AdsLeaseRef) {
    return adsConversionEventRepository.claimForSending(input)
  }

  /** Stamps the instant before the request to Meta starts; false when the lease is lost (nothing is sent then). */
  markSendStarted(input: AdsLeaseRef) {
    return adsConversionEventRepository.markSendStarted(input)
  }

  /**
   * Gives the lease back for the job's retry; null when the lease was lost. With
   * `onlyUnstarted` only a lease whose request never started moves (Meta cannot
   * have the event).
   */
  releaseClaim(input: AdsLeaseRef & { onlyUnstarted?: boolean }) {
    return adsConversionEventRepository.releaseClaim(input)
  }
}

export const adsConversionService = new AdsConversionService()
