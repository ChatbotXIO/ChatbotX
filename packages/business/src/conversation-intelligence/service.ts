import type { Transaction } from "@chatbotx.io/database/client"
import {
  attentionPriorityOf,
  type IntelligenceAnalysisRequest,
  type IntelligenceDetails,
  type IntelligenceLease,
  type IntelligenceOutput,
  type IntelligenceSettingsInput,
  type IntelligenceSource,
  intelligenceDefaultExamples,
  intelligenceDetails,
  intelligenceOutput,
  intelligenceSettingsInput,
  stripReferenceMarkers,
} from "@chatbotx.io/database/partials"
import {
  customerIssueRepository,
  conversationIntelligenceRepository as repository,
} from "@chatbotx.io/database/repositories"
import type {
  ConversationEpisodeModel,
  MessageModel,
} from "@chatbotx.io/database/types"
import { activationCacheTag, intelligenceActivation } from "./activation"

export type { IntelligenceActivation } from "./activation"

import { createId } from "@chatbotx.io/utils"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import { normalizeError } from "universal-error-normalizer"
import { BaseService } from "../base.service"
import { contactInboxService } from "../contact-inbox/service"
import {
  type ConversationMemberScope,
  conversationMemberScope,
} from "../conversation/member-scope"
import { conversationService } from "../conversation/service"
import { notFoundException } from "../errors"
import { logger } from "../logger"
import { messageService } from "../message/service"
import { resolveWorkspaceFreezeReasonById } from "../workspace-lifecycle/with-blocked-owner-guard"
import { manualIntelligenceAuthorized } from "./authorization"
import { intelligenceException } from "./exception"
import {
  ingestIntelligenceIssues,
  knownEpisodeFindings,
  restoreRetainedIssue,
} from "./issue-ingestion"
import {
  acceptanceOf,
  boundedContext,
  CI_BLOCKED_MODEL_RETRY_MS,
  CI_DAILY_AUTO_ANALYSES,
  CI_DAILY_LIMIT_RETRY_MS,
  CI_DAILY_WINDOW_MS,
  CI_EPISODE_GAP_MS,
  CI_LEASE_MS,
  CI_MAX_ATTEMPTS,
  CI_MAX_MESSAGES,
  CI_MAX_WORKSPACE_LEASES,
  CI_SENDER_ROLES,
  compareSources,
  eligibleMessage,
  hasCustomerSource,
  intelligenceOperationId,
  intelligenceReportCacheTag,
  isStaleAnalysis,
  normalizeIntents,
  sourceOf,
} from "./policy"

const EVIDENCE_REFERENCE = /^m([1-9][0-9]*)$/

export { intelligenceException } from "./exception"
export type IntelligenceJob = {
  workspaceId: string
  episodeId: string
  conversationId: string
  sourceRevision: number
  settingsVersion: number
  dueAt: string
}
export type IntelligenceScope = {
  workspaceId: string
  conversationId: string
  scope?: ConversationMemberScope
}

type SourceBatch = Map<
  string,
  Awaited<ReturnType<typeof messageService.findManyForIntelligence>>[number] & {
    digest?: Promise<string>
  }
>
function sourceKey(ref: { id: string; createdAt: string | Date }) {
  return `${ref.id}:${new Date(ref.createdAt).getTime()}`
}

class ConversationIntelligenceService extends BaseService {
  getSettings(workspaceId: string) {
    return repository.settings(workspaceId)
  }

  /** Cached activation: a fast pre-check only; writes re-read the settings under the workspace lock. */
  activation = intelligenceActivation

  /** Best-effort: the short TTL bounds a missed invalidation. */
  private async dropActivation(workspaceId: string) {
    try {
      await this.invalidateCacheTags(activationCacheTag(workspaceId))
    } catch (error) {
      logger.warn(
        { err: normalizeError(error), workspaceId },
        "Intelligence activation cache invalidation failed",
      )
    }
  }

  async assertWritable(workspaceId: string, allowExpired = false) {
    const { freezeReason } = await resolveWorkspaceFreezeReasonById(workspaceId)
    if (freezeReason && !(allowExpired && freezeReason === "ownerBlocked")) {
      throw intelligenceException("quotaExceeded", 403)
    }
  }

  private async activeWorkspace(workspaceId: string, tx?: Transaction) {
    const workspace = await repository.workspace(workspaceId, tx)
    if (!workspace || workspace.scheduledDeletionAt) {
      throw intelligenceException("sourceUnavailable", 409)
    }
    return workspace
  }

  async updateSettings(workspaceId: string, input: IntelligenceSettingsInput) {
    const request = intelligenceSettingsInput.parse(input)
    await this.assertWritable(workspaceId)
    const saved = await repository.locked(workspaceId, async (tx) => {
      await this.activeWorkspace(workspaceId, tx)
      const current = await repository.settings(workspaceId, tx)
      if ((current?.version ?? 0) !== request.expectedVersion) {
        throw intelligenceException("conflict", 409)
      }
      const effectiveIntents = (values: string[]) =>
        normalizeIntents(
          values.length ? values : [...intelligenceDefaultExamples],
        )
      if (
        current &&
        current.enabled === request.enabled &&
        current.idleSeconds === request.idleSeconds &&
        current.reasoning === request.reasoning &&
        JSON.stringify(effectiveIntents(current.intents)) ===
          JSON.stringify(effectiveIntents(request.intents)) &&
        JSON.stringify(
          intelligenceSettingsInput.shape.orderedModels.parse(
            current.orderedModels,
          ),
        ) === JSON.stringify(request.orderedModels)
      ) {
        return current
      }
      const enabling = request.enabled && !current?.enabled
      return repository.saveSettings(
        {
          workspaceId,
          enabled: request.enabled,
          version: request.expectedVersion + 1,
          enabledAt: enabling ? new Date() : (current?.enabledAt ?? null),
          activationVersion:
            (current?.activationVersion ?? 0) + Number(enabling),
          idleSeconds: request.idleSeconds,
          intents: normalizeIntents(request.intents),
          intentDefaultsVersion: 1,
          orderedModels: request.orderedModels,
          reasoning: request.reasoning,
        },
        tx,
      )
    })
    await this.dropActivation(workspaceId)
    return saved
  }

  async disable(workspaceId: string, expectedVersion: number) {
    await this.assertWritable(workspaceId, true)
    const saved = await repository.locked(workspaceId, async (tx) => {
      await this.activeWorkspace(workspaceId, tx)
      const setting = await repository.settings(workspaceId, tx)
      if ((setting?.version ?? 0) !== expectedVersion) {
        throw intelligenceException("conflict", 409)
      }
      if (setting) {
        await repository.disable(workspaceId, tx)
      }
      return repository.settings(workspaceId, tx)
    })
    await this.dropActivation(workspaceId)
    return saved
  }

  async assertAccess(input: IntelligenceScope) {
    const conversation = await conversationService.findByOrFail({
      where: { id: input.conversationId, workspaceId: input.workspaceId },
    })
    if (!conversationMemberScope.allows(input.scope, conversation)) {
      throw notFoundException("Conversation not found")
    }
    return conversation
  }

  toJob(episode: ConversationEpisodeModel): IntelligenceJob {
    return {
      workspaceId: episode.workspaceId,
      conversationId: episode.conversationId,
      episodeId: episode.id,
      sourceRevision: episode.sourceRevision,
      settingsVersion: episode.settingsVersion,
      dueAt: episode.dueAt.toISOString(),
    }
  }

  /** The accepted message is already durable on its shard. No provider calls here. */
  async accept(message: MessageModel): Promise<IntelligenceJob | null> {
    if (!eligibleMessage(message)) {
      return null
    }
    if (!(await this.activation(message.workspaceId)).enabled) {
      return null
    }
    return this.acceptEligible(message)
  }

  /**
   * The retry of an acceptance that failed inline, and the webchat hand-off.
   * Re-reads the stored message (writing the send stamp first when asked; the
   * stamp is claimed once, so a retry keeps the original time). Errors
   * propagate so the job retries.
   */
  async acceptStored(ref: {
    workspaceId: string
    messageId: string
    createdAt: string
    stampAt?: string
  }): Promise<IntelligenceJob | null> {
    if (!(await this.activation(ref.workspaceId)).enabled) {
      return null
    }
    const key = {
      workspaceId: ref.workspaceId,
      id: ref.messageId,
      createdAt: new Date(ref.createdAt),
    }
    const message = ref.stampAt
      ? await messageService.stampIntelligenceAcceptance(
          key,
          new Date(ref.stampAt),
        )
      : await messageService.findWithAttachments({
          ...key,
          consistentRead: true,
        })
    return message ? this.accept(message) : null
  }

  private async acceptEligible(
    message: MessageModel,
  ): Promise<IntelligenceJob | null> {
    const conversation = await this.assertAccess({
      workspaceId: message.workspaceId,
      conversationId: message.conversationId,
    })
    if (conversationKindOfSource(conversation.sourceId) !== "direct") {
      return null
    }
    const contactInbox = await contactInboxService.findByIdForWorkspace({
      workspaceId: message.workspaceId,
      id: message.contactInboxId,
    })
    if (!contactInbox || contactInbox.channel === "smtp") {
      return null
    }
    // Per-conversation: accepting a message never waits on other conversations.
    return repository.lockedConversation(
      message.workspaceId,
      message.conversationId,
      async (tx) => {
        await this.activeWorkspace(message.workspaceId, tx)
        const setting = await repository.settings(message.workspaceId, tx)
        if (!(setting?.enabled && setting.enabledAt)) {
          return null
        }
        const acceptance = acceptanceOf(message, setting.enabledAt)
        if (!acceptance) {
          return null
        }
        const acceptedAt = new Date(acceptance.acceptedAt)
        const source = await sourceOf(message, acceptance.acceptedAt)
        let episode: ConversationEpisodeModel | null = await repository.current(
          message.workspaceId,
          message.conversationId,
          tx,
        )
        // A replay from an older episode must never move the current boundary.
        let startedAt: Date | undefined
        if (
          episode?.activationVersion === setting.activationVersion &&
          (acceptedAt < episode.startedAt ||
            (episode.closedAt && acceptedAt <= episode.closedAt))
        ) {
          const [previous] = await repository.episodeAt(
            message.workspaceId,
            message.conversationId,
            setting.activationVersion,
            acceptedAt,
            tx,
          )
          const recorded = !!previous && previous.lastEligibleAt >= acceptedAt
          // Queued acceptance can run after the reply to the message opened the
          // episode: a message no episode covers then belongs to this one.
          if (
            !(recorded || episode.closedAt) &&
            episode.startedAt.getTime() - acceptedAt.getTime() <
              CI_EPISODE_GAP_MS
          ) {
            startedAt = acceptedAt
          } else {
            if (!recorded) {
              logger.info(
                {
                  workspaceId: message.workspaceId,
                  conversationId: message.conversationId,
                  messageId: message.id,
                },
                "Late message outside open intelligence episode",
              )
            }
            return null
          }
        }
        if (
          episode &&
          !episode.closedAt &&
          (episode.activationVersion !== setting.activationVersion ||
            acceptedAt.getTime() - episode.lastEligibleAt.getTime() >=
              CI_EPISODE_GAP_MS)
        ) {
          await repository.updateEpisode(
            message.workspaceId,
            episode.id,
            {
              closedAt: acceptedAt,
              closeReason:
                episode.activationVersion === setting.activationVersion
                  ? "idleGap"
                  : "activationChanged",
            },
            tx,
          )
          episode = null
        }
        if (episode?.closedAt) {
          episode = null
        }
        if (episode?.sources.some((ref) => ref.id === message.id)) {
          return null
        }
        // Provenance's original acceptance time prevents old retries displaced
        // from the bounded window from incrementing the revision again.
        if (
          episode &&
          (episode.sources.length >= CI_MAX_MESSAGES ||
            episode.eligibleMessageCount > episode.sources.length)
        ) {
          const oldest = episode.sources[0]
          if (
            oldest
              ? compareSources(source, oldest) < 0
              : acceptedAt <= episode.lastEligibleAt
          ) {
            return null
          }
        }
        const lastEligibleAt = new Date(
          Math.max(
            acceptedAt.getTime(),
            episode?.lastEligibleAt.getTime() ?? 0,
          ),
        )
        const dueAt = new Date(
          lastEligibleAt.getTime() + setting.idleSeconds * 1000,
        )
        const sources = [...(episode?.sources ?? []), source]
          .sort(compareSources)
          .slice(-CI_MAX_MESSAGES)
        const data = {
          sources,
          lastEligibleAt,
          autoDueAt: dueAt,
          dueAt,
          sourceRevision: (episode?.sourceRevision ?? 0) + 1,
          settingsVersion: setting.version,
          eligibleMessageCount: (episode?.eligibleMessageCount ?? 0) + 1,
          attempts: 0,
          manualRequest: null,
          errorCode: null,
          jobState: "pending" as const,
        }
        const saved = episode
          ? await repository.updateEpisode(
              message.workspaceId,
              episode.id,
              startedAt ? { ...data, startedAt } : data,
              tx,
            )
          : await repository.insertEpisode(
              {
                ...data,
                workspaceId: message.workspaceId,
                conversationId: message.conversationId,
                contactId: conversation.contactId,
                inboxId: contactInbox.inboxId,
                activationVersion: setting.activationVersion,
                activationStartedAt: setting.enabledAt,
                startedAt: acceptedAt,
              },
              tx,
            )
        // A bot or agent message alone (a broadcast nobody answered) is kept as
        // context but schedules nothing until the customer writes.
        return hasCustomerSource(saved.sources) ? this.toJob(saved) : null
      },
    )
  }

  async sourceBatch(workspaceId: string, sources: IntelligenceSource[]) {
    const unique = new Map<string, IntelligenceSource>()
    for (const ref of sources) {
      unique.set(sourceKey(ref), ref)
    }
    const refs = [...unique.values()]
    const messages: SourceBatch = new Map()
    for (let offset = 0; offset < refs.length; offset += 500) {
      const rows = await messageService
        .findManyForIntelligence(
          workspaceId,
          refs
            .slice(offset, offset + 500)
            .map((ref) => ({ id: ref.id, createdAt: new Date(ref.createdAt) })),
        )
        .catch(() => {
          throw intelligenceException("storageUnavailable", 503)
        })
      for (const row of rows) {
        const key = sourceKey(row)
        if (!messages.has(key)) {
          messages.set(key, { ...row })
        }
      }
    }
    return messages
  }

  private async changedSources(
    episode: ConversationEpisodeModel,
    messages: SourceBatch,
  ) {
    const sources: ConversationEpisodeModel["sources"] = []
    let changed = false
    for (const source of episode.sources) {
      const message = messages.get(sourceKey(source))
      if (
        !message ||
        message.conversationId !== episode.conversationId ||
        !eligibleMessage(message)
      ) {
        changed = true
        continue
      }
      const current = await sourceOf(message, source.acceptedAt)
      if (current.hash !== source.hash) {
        changed = true
      }
      sources.push(current)
    }
    return changed ? sources : null
  }

  private async refreshSources(
    episode: ConversationEpisodeModel,
    tx: Transaction,
    sources: IntelligenceSource[] | null,
    preserveLease = false,
  ) {
    if (!sources) {
      return episode
    }
    const now = new Date()
    const setting = await repository.settings(episode.workspaceId, tx)
    const dueAt = new Date(now.getTime() + (setting?.idleSeconds ?? 600) * 1000)
    return repository.updateEpisode(
      episode.workspaceId,
      episode.id,
      {
        sources,
        sourceRevision: episode.sourceRevision + 1,
        attempts: 0,
        eligibleMessageCount: Math.max(
          sources.length,
          episode.eligibleMessageCount -
            episode.sources.length +
            sources.length,
        ),
        manualRequest: null,
        latestAnalysisId: null,
        attentionPriority: null,
        processingSnapshot: preserveLease ? episode.processingSnapshot : null,
        dueAt,
        autoDueAt: dueAt,
        jobState: sources.length ? "pending" : "invalidated",
        errorCode: sources.length ? null : "sourceUnavailable",
      },
      tx,
    )
  }

  async readSources(
    episode: Pick<ConversationEpisodeModel, "workspaceId" | "conversationId">,
    sources: IntelligenceSource[],
    batch?: SourceBatch,
  ) {
    const rows = batch ?? (await this.sourceBatch(episode.workspaceId, sources))
    const messages = await Promise.all(
      sources.map(async (source) => {
        const message = rows.get(sourceKey(source))
        if (
          !message ||
          message.conversationId !== episode.conversationId ||
          !eligibleMessage(message)
        ) {
          return null
        }
        // A batch belongs to one read. Never reuse a digest across requests or shard rechecks.
        message.digest ??= sourceOf(message, source.acceptedAt).then(
          (current) => current.hash,
        )
        if ((await message.digest) !== source.hash) {
          return null
        }
        return {
          source,
          text: message.text ?? "",
          // eligibleMessage admits only the sender types in CI_SENDER_ROLES.
          sender: message.senderType as keyof typeof CI_SENDER_ROLES,
        }
      }),
    )
    return messages.some((message) => message === null)
      ? null
      : messages.filter((message) => message !== null)
  }

  async context(episode: ConversationEpisodeModel, batch?: SourceBatch) {
    const sources = await this.readSources(episode, episode.sources, batch)
    return sources ? boundedContext(sources) : null
  }

  async get(input: IntelligenceScope) {
    await this.assertAccess(input)
    const settings = await repository.settings(input.workspaceId)
    const episode = await repository.current(
      input.workspaceId,
      input.conversationId,
    )
    const latest = episode?.latestAnalysisId
      ? await repository.latest(
          input.workspaceId,
          episode.id,
          episode.latestAnalysisId,
        )
      : null
    const batch = await this.sourceBatch(input.workspaceId, [
      ...(episode?.sources ?? []),
      ...(latest?.sources ?? []),
    ])
    const valid =
      latest &&
      episode &&
      intelligenceOutput.safeParse(latest.output).success &&
      (await this.readSources(episode, latest.sources, batch))
    const context = episode ? await this.context(episode, batch) : null
    const reusable = !!(
      valid &&
      latest &&
      episode &&
      latest.sourceRevision === episode.sourceRevision &&
      latest.settingsVersion === settings?.version
    )
    let blockedReason: string | null = null
    if (!settings?.enabled) {
      blockedReason = "disabled"
    } else if (
      !episode ||
      episode.activationVersion !== settings.activationVersion
    ) {
      blockedReason = "empty"
    } else if (!context?.length) {
      blockedReason = "sourceUnavailable"
    } else if (
      episode.jobState === "invalidated" &&
      episode.errorCode === "invalidOutput"
    ) {
      blockedReason = "tooManyOccurrences"
    }
    return {
      preview: {
        included: context?.length ?? 0,
        characters:
          context?.reduce((total, message) => total + message.text.length, 0) ??
          0,
        firstMessageAt: context?.[0]?.source.createdAt ?? null,
        lastMessageAt: context?.at(-1)?.source.createdAt ?? null,
        charge: reusable ? ("none" as const) : ("usageBased" as const),
        blockedReason,
      },
      enabled: settings?.enabled ?? false,
      settingsVersion: settings?.version ?? 0,
      episode: episode
        ? {
            id: episode.id,
            sourceRevision: episode.sourceRevision,
            settingsVersion: episode.settingsVersion,
            eligibleMessageCount: episode.eligibleMessageCount,
            dueAt: episode.dueAt,
            autoDueAt: episode.autoDueAt,
            jobState: settings?.enabled
              ? episode.jobState
              : ("disabled" as const),
            errorCode: episode.errorCode,
            attempts: episode.attempts,
          }
        : null,
      analysis: valid ? latest : null,
      stale: !!(
        latest &&
        episode &&
        isStaleAnalysis(latest, episode, settings?.version)
      ),
      sourceUnavailable: !!latest && !valid,
    }
  }

  /**
   * What the `conversation_*` system fields render: the latest analysis of the
   * conversation, or of the contact's newest analyzed one. Null while the
   * feature is off, before any analysis, or once a cited message was deleted
   * or changed, so a variable never shows text its sources no longer back.
   */
  async variableValues(input: {
    workspaceId: string
    contactId: string
    conversationId?: string
  }) {
    const settings = await repository.settings(input.workspaceId)
    if (!settings?.enabled) {
      return null
    }
    const row = await repository.latestAnalyzed(input)
    const parsed = row
      ? intelligenceOutput.safeParse(row.analysis.output)
      : null
    if (
      !(
        row &&
        parsed?.success &&
        (await this.readSources(row.episode, row.analysis.sources))
      )
    ) {
      return null
    }
    const output = stripReferenceMarkers(parsed.data)
    return {
      summary: output.summary,
      nextAction: output.nextAction,
      outcome: output.outcome,
      intents: output.intents.map((intent) => intent.label),
    }
  }

  async history(input: IntelligenceScope & { before?: string }) {
    await this.assertAccess(input)
    const rows = await repository.episodes(
      input.workspaceId,
      input.conversationId,
      input.before,
    )
    const page = rows.slice(0, 20)
    const versions = await repository.analysesById(
      input.workspaceId,
      page.flatMap((row) =>
        row.latestAnalysisId ? [row.latestAnalysisId] : [],
      ),
    )
    const byId = new Map(versions.map((item) => [item.id, item]))
    const batch = await this.sourceBatch(
      input.workspaceId,
      versions.flatMap((item) => item.sources),
    )
    return {
      items: await Promise.all(
        page.map(async (row) => {
          const analysis = row.latestAnalysisId
            ? byId.get(row.latestAnalysisId)
            : null
          const valid =
            analysis &&
            analysis.episodeId === row.id &&
            intelligenceOutput.safeParse(analysis.output).success &&
            (await this.readSources(row, analysis.sources, batch))
          return {
            id: row.id,
            startedAt: row.startedAt,
            closedAt: row.closedAt,
            jobState: row.jobState,
            latestAnalysisId: row.latestAnalysisId,
            title: valid ? analysis.output.title : null,
            outcome: valid ? analysis.output.outcome : null,
          }
        }),
      ),
      nextCursor: rows.length > 20 ? (rows[19]?.id ?? null) : null,
    }
  }

  async versions(
    input: IntelligenceScope & { episodeId: string; before?: string },
  ) {
    await this.assertAccess(input)
    const episode = await repository.episode(input.workspaceId, input.episodeId)
    if (!episode || episode.conversationId !== input.conversationId) {
      throw notFoundException("Episode not found")
    }
    const rows = await repository.versions(
      input.workspaceId,
      episode.id,
      input.before,
    )
    return {
      items: rows.slice(0, 20).map((row) => ({
        id: row.id,
        versionNo: row.versionNo,
        analyzedAt: row.analyzedAt,
      })),
      nextCursor: rows.length > 20 ? (rows[19]?.id ?? null) : null,
    }
  }

  /** Conversation of each readable episode, for a source whose analysis is gone. */
  async readableEpisodes(
    input: IntelligenceScope,
    ids: string[],
    tx?: Transaction,
  ) {
    const readable = new Map<string, string>()
    const scope = conversationMemberScope.sqlWhere(input.scope)
    for (let start = 0; start < ids.length; start += 500) {
      for (const row of await customerIssueRepository.readableEpisodes(
        input.workspaceId,
        ids.slice(start, start + 500),
        scope,
        tx,
      )) {
        readable.set(row.id, row.conversationId)
      }
    }
    return readable
  }

  async readableAnalyses(
    input: IntelligenceScope,
    ids: string[],
    tx?: Transaction,
  ) {
    const readable = new Map<
      string,
      { episodeId: string; conversationId: string; sourceCount: number }
    >()
    const scope = conversationMemberScope.sqlWhere(input.scope)
    for (let start = 0; start < ids.length; start += 500) {
      const records = await customerIssueRepository.analyses(
        input.workspaceId,
        ids.slice(start, start + 500),
        scope,
        tx,
      )
      for (let offset = 0; offset < records.length; offset += 50) {
        const chunk = records.slice(offset, offset + 50)
        const batch = await this.sourceBatch(
          input.workspaceId,
          chunk.flatMap((row) => row.analysis.sources),
        )
        for (const { analysis, episode } of chunk) {
          if (
            intelligenceOutput.safeParse(analysis.output).success &&
            (await this.readSources(episode, analysis.sources, batch))
          ) {
            readable.set(analysis.id, {
              episodeId: episode.id,
              conversationId: episode.conversationId,
              sourceCount: analysis.sources.length,
            })
          }
        }
      }
    }
    return readable
  }

  private async loadAnalysis(
    input: IntelligenceScope & { analysisId: string },
  ) {
    await this.assertAccess(input)
    const analysis = await repository.analysis(
      input.workspaceId,
      input.analysisId,
    )
    const episode = analysis
      ? await repository.episode(input.workspaceId, analysis.episodeId)
      : null
    if (
      !(analysis && episode) ||
      episode.conversationId !== input.conversationId
    ) {
      throw notFoundException("Analysis not found")
    }
    const messages = intelligenceOutput.safeParse(analysis.output).success
      ? await this.readSources(episode, analysis.sources)
      : null
    return { analysis, messages }
  }

  async analysis(input: IntelligenceScope & { analysisId: string }) {
    const { analysis, messages } = await this.loadAnalysis(input)
    if (!messages) {
      throw intelligenceException("sourceUnavailable")
    }
    return analysis
  }

  async request(
    input: IntelligenceScope &
      IntelligenceAnalysisRequest & {
        actor: string
        assertModelReady?: (
          models: IntelligenceSettingsInput["orderedModels"],
        ) => Promise<void>
      },
  ) {
    await this.assertAccess(input)
    await this.assertWritable(input.workspaceId)
    const prepare = async (tx?: Transaction) => {
      await this.activeWorkspace(input.workspaceId, tx)
      const settings = await repository.settings(input.workspaceId, tx)
      const episode = await repository.current(
        input.workspaceId,
        input.conversationId,
        tx,
      )
      if (!settings?.enabled) {
        throw intelligenceException("disabled")
      }
      if (
        !episode ||
        episode.activationVersion !== settings.activationVersion ||
        !hasCustomerSource(episode.sources)
      ) {
        throw intelligenceException("empty")
      }
      if (
        episode.id !== input.episodeId ||
        episode.sourceRevision !== input.expectedSourceRevision ||
        settings.version !== input.expectedSettingsVersion
      ) {
        throw intelligenceException("conflict", 409)
      }
      if (
        !(
          (await repository.sourceAvailable(
            input.workspaceId,
            episode.inboxId,
            tx,
          )) &&
          (tx || (await this.readSources(episode, episode.sources)))
        )
      ) {
        throw intelligenceException("sourceUnavailable")
      }
      const analysis = episode.latestAnalysisId
        ? await repository.latest(
            input.workspaceId,
            episode.id,
            episode.latestAnalysisId,
            tx,
          )
        : null
      if (
        analysis?.sourceRevision === episode.sourceRevision &&
        analysis.settingsVersion === settings.version
      ) {
        return {
          disposition: "reused" as const,
          analysisId: analysis.id,
          job: this.toJob(episode),
        }
      }
      if (
        episode.processingSnapshot &&
        new Date(episode.processingSnapshot.until) > new Date()
      ) {
        return {
          disposition: "running" as const,
          analysisId: null,
          job: this.toJob(episode),
        }
      }
      if (
        episode.jobState === "invalidated" &&
        episode.errorCode === "invalidOutput"
      ) {
        throw intelligenceException("tooManyOccurrences")
      }
      if (!tx) {
        await input.assertModelReady?.(settings.orderedModels)
        return null
      }
      const at = new Date()
      const updated = await repository.updateEpisode(
        input.workspaceId,
        episode.id,
        {
          settingsVersion: settings.version,
          dueAt: at,
          // A spent budget starts again: an admin asks after fixing the cause.
          // One still in use is kept, so repeated requests never extend it.
          attempts: episode.attempts >= CI_MAX_ATTEMPTS ? 0 : episode.attempts,
          errorCode: null,
          jobState: "pending",
          manualRequest: {
            at: at.toISOString(),
            actor: input.actor,
            sourceRevision: episode.sourceRevision,
            settingsVersion: settings.version,
          },
        },
        tx,
      )
      return {
        disposition: "queued" as const,
        analysisId: null,
        job: this.toJob(updated),
      }
    }
    const ready = await prepare()
    if (ready) {
      return ready
    }
    // Recheck the tuple and possible reuse after model discovery, under the workspace lock.
    return repository.locked(input.workspaceId, async (tx) => {
      const result = await prepare(tx)
      if (!result) {
        throw intelligenceException("conflict", 409)
      }
      return result
    })
  }

  deferBlocked(job: IntelligenceJob) {
    return repository.deferBlocked(job)
  }

  async claim(job: IntelligenceJob) {
    const inactive = { status: "inactive" } as const
    const { freezeReason } = await resolveWorkspaceFreezeReasonById(
      job.workspaceId,
    )
    if (freezeReason) {
      return inactive
    }
    const result = await repository.locked(job.workspaceId, async (tx) => {
      const workspace = await repository.workspace(job.workspaceId, tx)
      if (!workspace || workspace.scheduledDeletionAt) {
        return inactive
      }
      const setting = await repository.settings(job.workspaceId, tx)
      let episode = await repository.episode(job.workspaceId, job.episodeId, tx)
      if (
        !(setting?.enabled && episode) ||
        episode.activationVersion !== setting.activationVersion ||
        episode.conversationId !== job.conversationId ||
        episode.jobState === "completed" ||
        episode.jobState === "invalidated" ||
        !hasCustomerSource(episode.sources) ||
        (episode.processingSnapshot &&
          Date.parse(episode.processingSnapshot.until) > Date.now())
      ) {
        return inactive
      }
      if (episode.settingsVersion !== setting.version) {
        return { status: "syncSettings", episode } as const
      }
      if (episode.attempts >= CI_MAX_ATTEMPTS) {
        return inactive
      }
      if (
        episode.manualRequest &&
        !(await manualIntelligenceAuthorized(episode))
      ) {
        episode = await repository.updateEpisode(
          job.workspaceId,
          episode.id,
          {
            manualRequest: null,
            dueAt: episode.autoDueAt,
          },
          tx,
        )
      }
      if (episode.dueAt > new Date()) {
        return { status: "reschedule", job: this.toJob(episode) } as const
      }
      const active = await repository.activeLeaseCount(job.workspaceId, tx)
      if (active >= CI_MAX_WORKSPACE_LEASES) {
        return { status: "slotsFull" } as const
      }
      if (
        episode.sourceRevision !== job.sourceRevision ||
        episode.settingsVersion !== job.settingsVersion
      ) {
        return { status: "reschedule", job: this.toJob(episode) } as const
      }
      const saved = episode.manualRequest
        ? 0
        : await repository.automaticAnalysesSince(
            job.workspaceId,
            new Date(Date.now() - CI_DAILY_WINDOW_MS),
            CI_DAILY_AUTO_ANALYSES,
            tx,
          )
      // Let an in-flight lease settle before assigning the last automatic slot.
      // A failed attempt frees the slot without deferring this episode for an hour.
      if (
        saved < CI_DAILY_AUTO_ANALYSES &&
        saved + active >= CI_DAILY_AUTO_ANALYSES
      ) {
        return { status: "slotsFull" } as const
      }
      if (saved >= CI_DAILY_AUTO_ANALYSES) {
        // Deferred, not failed: no attempt is spent and a new message or a
        // manual request still moves it. The schedule retries after the delay.
        await repository.updateEpisode(
          job.workspaceId,
          episode.id,
          {
            dueAt: new Date(Date.now() + CI_DAILY_LIMIT_RETRY_MS),
            errorCode: "dailyLimit",
          },
          tx,
        )
        logger.info(
          { workspaceId: job.workspaceId, episodeId: episode.id },
          "Conversation analysis deferred by the daily automatic limit",
        )
        return { status: "dailyLimit" } as const
      }
      if (
        !(await repository.sourceAvailable(
          job.workspaceId,
          episode.inboxId,
          tx,
        ))
      ) {
        await repository.updateEpisode(
          job.workspaceId,
          episode.id,
          { jobState: "invalidated", errorCode: "sourceUnavailable" },
          tx,
        )
        return inactive
      }
      const lease: IntelligenceLease = {
        id: createId(),
        until: new Date(Date.now() + CI_LEASE_MS).toISOString(),
        sourceRevision: episode.sourceRevision,
        settingsVersion: setting.version,
        attempt: episode.attempts + 1,
        origin: episode.manualRequest ? "manual" : "automatic",
        language: workspace.language,
      }
      const updated = await repository.updateEpisode(
        job.workspaceId,
        episode.id,
        {
          processingSnapshot: lease,
          attempts: lease.attempt,
          jobState: "running",
          errorCode: null,
        },
        tx,
      )
      return {
        status: "claimed" as const,
        episode: updated,
        setting,
        lease,
        timezone: workspace.timezone,
        known: await knownEpisodeFindings(job.workspaceId, episode.id, tx),
      }
    })
    if (result.status !== "syncSettings") {
      return result
    }
    // schedule reads the shard outside the workspace lock and rechecks the tuple.
    const [latest] = await this.schedule([{ episode: result.episode }])
    return latest ? { status: "reschedule" as const, job: latest } : inactive
  }

  /** nextDue only sees work due now. Refresh the delay held behind an active job. */
  async futureJob(job: IntelligenceJob) {
    const episode = await repository.episode(job.workspaceId, job.episodeId)
    if (
      !episode ||
      episode.conversationId !== job.conversationId ||
      episode.jobState !== "pending" ||
      episode.attempts >= CI_MAX_ATTEMPTS ||
      episode.dueAt <= new Date() ||
      !hasCustomerSource(episode.sources) ||
      (episode.processingSnapshot &&
        Date.parse(episode.processingSnapshot.until) > Date.now())
    ) {
      return null
    }
    const setting = await repository.settings(job.workspaceId)
    if (
      !setting?.enabled ||
      episode.activationVersion !== setting.activationVersion ||
      episode.settingsVersion !== setting.version
    ) {
      return null
    }
    return this.toJob(episode)
  }

  private releaseRunning(episode: ConversationEpisodeModel, tx: Transaction) {
    const exhausted = episode.attempts >= CI_MAX_ATTEMPTS
    return repository.updateEpisode(
      episode.workspaceId,
      episode.id,
      {
        processingSnapshot: null,
        jobState: exhausted ? "failed" : "pending",
        errorCode: exhausted ? "attemptBudgetExhausted" : null,
        ...(exhausted ? { manualRequest: null } : {}),
      },
      tx,
    )
  }

  private async recoverLease(candidate: ConversationEpisodeModel) {
    await repository.locked(candidate.workspaceId, async (tx) => {
      const row = await repository.episode(
        candidate.workspaceId,
        candidate.id,
        tx,
      )
      if (
        row?.jobState !== "running" ||
        row.processingSnapshot?.id !== candidate.processingSnapshot?.id ||
        row.attempts !== candidate.attempts ||
        row.activationVersion !== candidate.activationVersion ||
        row.sourceRevision !== candidate.sourceRevision ||
        row.settingsVersion !== candidate.settingsVersion ||
        (row.processingSnapshot &&
          Date.parse(row.processingSnapshot.until) > Date.now())
      ) {
        return
      }
      await this.releaseRunning(row, tx)
      logger.warn(
        {
          workspaceId: row.workspaceId,
          episodeId: row.id,
          attempt: row.attempts,
          revision: row.sourceRevision,
        },
        "Recovered expired conversation analysis lease",
      )
    })
  }

  /**
   * Refund a lease when generation was cancelled before the model call
   * because the platform was busy or the settings changed.
   */
  releaseBusy(job: IntelligenceJob, lease: IntelligenceLease) {
    return repository.locked(job.workspaceId, async (tx) => {
      const episode = await repository.episode(
        job.workspaceId,
        job.episodeId,
        tx,
      )
      if (episode?.processingSnapshot?.id !== lease.id) {
        return
      }
      if (episode.sourceRevision !== lease.sourceRevision) {
        await repository.updateEpisode(
          job.workspaceId,
          episode.id,
          { processingSnapshot: null },
          tx,
        )
        return "superseded" as const
      }
      await repository.updateEpisode(
        job.workspaceId,
        episode.id,
        {
          processingSnapshot: null,
          attempts: Math.max(0, lease.attempt - 1),
          jobState: "pending",
        },
        tx,
      )
    })
  }

  async finish(
    job: IntelligenceJob,
    lease: IntelligenceLease,
    result: {
      output: IntelligenceOutput
      details?: IntelligenceDetails
      model: string
      usage: { inputTokens: number; outputTokens: number }
    },
    snapshot?: ConversationEpisodeModel,
  ) {
    const claimed =
      snapshot ?? (await repository.episode(job.workspaceId, job.episodeId))
    if (
      !claimed ||
      claimed.id !== job.episodeId ||
      claimed.workspaceId !== job.workspaceId ||
      claimed.conversationId !== job.conversationId ||
      claimed.processingSnapshot?.id !== lease.id
    ) {
      return null
    }
    const batch = await this.sourceBatch(job.workspaceId, claimed.sources)
    const sources = await this.readSources(claimed, claimed.sources, batch)
    const selected = sources && boundedContext(sources)
    const replacement = selected
      ? null
      : await this.changedSources(claimed, batch)
    const saved = await repository.locked(job.workspaceId, async (tx) => {
      await this.activeWorkspace(job.workspaceId, tx)
      const setting = await repository.settings(job.workspaceId, tx)
      const episode = await repository.episode(
        job.workspaceId,
        job.episodeId,
        tx,
      )
      if (!episode || episode.processingSnapshot?.id !== lease.id) {
        return null
      }
      if (
        episode.jobState !== "running" ||
        episode.sourceRevision !== lease.sourceRevision
      ) {
        await repository.updateEpisode(
          job.workspaceId,
          episode.id,
          { processingSnapshot: null },
          tx,
        )
        return null
      }
      if (Date.parse(episode.processingSnapshot.until) <= Date.now()) {
        await this.releaseRunning(episode, tx)
        return null
      }
      if (!selected || claimed.sourceRevision !== lease.sourceRevision) {
        await this.refreshSources(episode, tx, replacement)
        return null
      }
      const authorized =
        !!(await repository.sourceAvailable(
          job.workspaceId,
          episode.inboxId,
          tx,
        )) &&
        (lease.origin !== "manual" ||
          (await manualIntelligenceAuthorized(episode)))
      if (
        !(authorized && setting?.enabled) ||
        episode.activationVersion !== setting.activationVersion ||
        episode.conversationId !== job.conversationId ||
        episode.settingsVersion !== lease.settingsVersion ||
        setting.version !== lease.settingsVersion ||
        episode.sourceRevision !== lease.sourceRevision ||
        new Date(lease.until) <= new Date()
      ) {
        await repository.updateEpisode(
          job.workspaceId,
          episode.id,
          {
            processingSnapshot: null,
            manualRequest: null,
            jobState:
              episode.attempts >= CI_MAX_ATTEMPTS ? "failed" : "pending",
            dueAt: episode.autoDueAt,
            errorCode:
              episode.attempts >= CI_MAX_ATTEMPTS
                ? "attemptBudgetExhausted"
                : null,
          },
          tx,
        )
        return null
      }
      // A schema mismatch (an unknown finding code or criterion) is the model's
      // output, not a provider failure.
      const parsedOutput = intelligenceOutput.safeParse(result.output)
      const parsedDetails = result.details
        ? intelligenceDetails.safeParse(result.details)
        : null
      if (!parsedOutput.success || parsedDetails?.success === false) {
        throw intelligenceException("invalidOutput")
      }
      // Citations belong in refs; drop any the model also wrote into prose.
      const output = stripReferenceMarkers(parsedOutput.data)
      const details = stripReferenceMarkers(parsedDetails?.data ?? null)
      const permittedRefs = new Set(selected.map((_, index) => `m${index + 1}`))
      if (
        [
          ...output.refs,
          ...output.intents.flatMap((intent) => intent.refs),
          ...(details
            ? [
                ...details.issues,
                ...details.commitments,
                ...details.findings,
                ...details.evaluations,
                ...details.improvements,
              ].flatMap((item) => item.refs)
            : []),
        ].some((ref) => !permittedRefs.has(ref))
      ) {
        throw intelligenceException("invalidOutput")
      }
      const analysis = await repository.insertAnalysis(
        {
          workspaceId: job.workspaceId,
          episodeId: episode.id,
          sourceRevision: lease.sourceRevision,
          settingsVersion: lease.settingsVersion,
          versionNo: await repository.nextVersion(episode.id, tx),
          contentLanguage: lease.language,
          output,
          details,
          sources: selected.map((message) => message.source),
          coverage: {
            eligible: episode.eligibleMessageCount,
            included: selected.length,
            omitted: episode.eligibleMessageCount - selected.length,
            partial: selected.length < episode.eligibleMessageCount,
          },
          model: result.model,
          triggerOrigin: lease.origin,
          requestedBy: episode.manualRequest?.actor ?? null,
          operationId: intelligenceOperationId(episode.id, lease),
          usage: result.usage,
        },
        tx,
      )
      await repository.updateEpisode(
        job.workspaceId,
        episode.id,
        {
          latestAnalysisId: analysis.id,
          attentionPriority: attentionPriorityOf(output.priority),
          jobState: "completed",
          processingSnapshot: null,
          errorCode: null,
        },
        tx,
      )
      if (details) {
        const customerRefs = new Set(
          selected.flatMap((message, index) =>
            CI_SENDER_ROLES[message.sender] === "customer"
              ? [`m${index + 1}`]
              : [],
          ),
        )
        await ingestIntelligenceIssues(
          episode,
          analysis,
          details,
          tx,
          customerRefs,
        )
      }
      return analysis
    })
    if (saved) {
      await this.invalidateIntelligence(job.workspaceId, [job.conversationId])
    }
    return saved
  }

  async fail(
    job: IntelligenceJob,
    lease: IntelligenceLease,
    reason:
      | "tooManyOccurrences"
      | "providerError"
      | "modelUnavailable"
      | "invalidOutput"
      | "sourceUnavailable"
      | "quotaExceeded",
  ) {
    let replacement: IntelligenceSource[] | null = null
    if (reason === "sourceUnavailable") {
      const snapshot = await repository.episode(job.workspaceId, job.episodeId)
      if (
        snapshot?.processingSnapshot?.id === lease.id &&
        snapshot.sourceRevision === lease.sourceRevision
      ) {
        const batch = await this.sourceBatch(job.workspaceId, snapshot.sources)
        replacement = await this.changedSources(snapshot, batch)
      }
    }
    return repository.locked(job.workspaceId, async (tx) => {
      const episode = await repository.episode(
        job.workspaceId,
        job.episodeId,
        tx,
      )
      if (!episode || episode.processingSnapshot?.id !== lease.id) {
        return
      }
      if (
        episode.jobState === "running" &&
        episode.sourceRevision === lease.sourceRevision &&
        Date.parse(episode.processingSnapshot.until) <= Date.now()
      ) {
        await this.releaseRunning(episode, tx)
        return
      }
      const sameRevision = episode.sourceRevision === lease.sourceRevision
      if (sameRevision && reason === "sourceUnavailable") {
        const refreshed = await this.refreshSources(episode, tx, replacement)
        if (refreshed.sourceRevision !== lease.sourceRevision) {
          return
        }
      }
      if (!sameRevision) {
        await repository.updateEpisode(
          job.workspaceId,
          episode.id,
          { processingSnapshot: null },
          tx,
        )
        return "superseded" as const
      }
      if (reason === "tooManyOccurrences") {
        // A deterministic ingestion limit cannot be fixed by another paid inference.
        await repository.updateEpisode(
          job.workspaceId,
          episode.id,
          {
            processingSnapshot: null,
            manualRequest: null,
            jobState: "invalidated",
            errorCode: "invalidOutput",
          },
          tx,
        )
        return
      }
      // Each attempt moves to the next model, so an earlier one is spent even
      // without credits. The last one is not: nothing is left to fall back to,
      // and it is tried again later instead of giving up on the conversation.
      const blocked =
        lease.attempt >= CI_MAX_ATTEMPTS &&
        (reason === "quotaExceeded" || reason === "modelUnavailable")
      await repository.updateEpisode(
        job.workspaceId,
        episode.id,
        {
          processingSnapshot: null,
          jobState: "failed",
          errorCode: reason,
          ...(blocked ? { attempts: lease.attempt - 1 } : {}),
          dueAt: new Date(
            Date.now() +
              (blocked
                ? CI_BLOCKED_MODEL_RETRY_MS
                : 2000 * 2 ** (lease.attempt - 1)),
          ),
        },
        tx,
      )
    })
  }

  async evidence(
    input: IntelligenceScope & { analysisId: string; referenceId: string },
  ) {
    const { messages } = await this.loadAnalysis(input)
    const index = EVIDENCE_REFERENCE.exec(input.referenceId)?.[1]
    const message = index ? messages?.[Number(index) - 1] : null
    if (!message) {
      throw notFoundException("Evidence not found")
    }
    return {
      messageId: message.source.id,
      createdAt: message.source.createdAt,
      text: message.text,
    }
  }

  private async invalidateIntelligence(
    workspaceId: string,
    conversationIds: string[],
  ) {
    try {
      await this.invalidateCacheTags([
        intelligenceReportCacheTag(workspaceId),
        ...conversationIds.map((id) => `conversations:${id}`),
      ])
    } catch {
      logger.warn(
        { workspaceId },
        "Conversation intelligence cache invalidation failed",
      )
    }
  }

  async reconcileConversation({
    workspaceId,
    conversationId,
  }: IntelligenceScope) {
    let before: { startedAt: Date; id: string } | undefined
    for (;;) {
      const page = await repository.conversationPage(
        workspaceId,
        conversationId,
        before,
      )
      if (!page.length) {
        return
      }
      const ids = page.map((row) => row.id)
      let after: { episodeId: string; id: string } | undefined
      for (;;) {
        const analyses = await repository.analysisPage(workspaceId, ids, after)
        // Include pending episodes even if they have never been analyzed.
        if (analyses.length || !after) {
          await this.reconcileAnalyses(
            workspaceId,
            analyses,
            after ? undefined : page,
          )
        }
        if (analyses.length < 50) {
          break
        }
        after = analyses.at(-1)
      }
      if (page.length < 50) {
        return
      }
      before = page.at(-1)
    }
  }

  private async reconcileAnalyses(
    workspaceId: string,
    analyses: Awaited<ReturnType<typeof repository.retentionPage>>,
    page?: ConversationEpisodeModel[],
  ) {
    const episodes =
      page ??
      (await repository.episodesById(workspaceId, [
        ...new Set(analyses.map((a) => a.episodeId)),
      ]))
    const byId = new Map(episodes.map((row) => [row.id, row]))
    const messages = await this.sourceBatch(workspaceId, [
      ...analyses.flatMap((row) => row.sources),
      ...(page ?? []).flatMap((row) => row.sources),
    ])
    const candidates: {
      episode: ConversationEpisodeModel
      analysis: (typeof analyses)[number]
    }[] = []
    for (const analysis of analyses) {
      const episode = byId.get(analysis.episodeId)
      if (
        episode &&
        !(await this.readSources(episode, analysis.sources, messages))
      ) {
        candidates.push({ analysis, episode })
      }
    }
    const changed = new Map<string, ConversationEpisodeModel>()
    for (const row of page ?? []) {
      if (
        row.sources.length &&
        !(await this.readSources(row, row.sources, messages))
      ) {
        changed.set(row.id, row)
      }
    }
    if (!(candidates.length || changed.size)) {
      return
    }
    // Reconfirm all missing or edited references before the first destructive write.
    const confirmed = await this.sourceBatch(workspaceId, [
      ...candidates.flatMap(({ analysis, episode }) => [
        ...analysis.sources,
        ...episode.sources,
      ]),
      ...[...changed.values()].flatMap((row) => row.sources),
    ])
    const invalid: typeof candidates = []
    for (const pair of candidates) {
      if (
        !(await this.readSources(
          pair.episode,
          pair.analysis.sources,
          confirmed,
        ))
      ) {
        invalid.push(pair)
      }
    }
    if (!(invalid.length || changed.size)) {
      return
    }
    const replacements = new Map<string, IntelligenceSource[]>()
    for (const pair of invalid) {
      changed.set(pair.episode.id, pair.episode)
    }
    for (const row of changed.values()) {
      const replacement = await this.changedSources(row, confirmed)
      if (replacement) {
        replacements.set(row.id, replacement)
      }
    }
    const dirty = await repository.locked(workspaceId, async (tx) => {
      const fresh = await repository.episodesById(
        workspaceId,
        episodes.map((row) => row.id),
        tx,
      )
      const current = new Map(fresh.map((row) => [row.id, row]))
      const retained = invalid.length
        ? await repository.analysesById(
            workspaceId,
            invalid.map(({ analysis }) => analysis.id),
            tx,
          )
        : []
      const versions = new Map(retained.map((row) => [row.id, row]))
      const removals: string[] = []
      for (const { analysis, episode } of invalid) {
        const row = current.get(episode.id)
        const stored = versions.get(analysis.id)
        if (
          row &&
          stored &&
          stored.episodeId === episode.id &&
          stored.sourceRevision === analysis.sourceRevision
        ) {
          removals.push(analysis.id)
        }
      }
      if (removals.length) {
        const issues = await customerIssueRepository.removeDetections(
          workspaceId,
          removals,
          tx,
        )
        await customerIssueRepository.removePendingCommitments(
          workspaceId,
          removals,
          tx,
        )
        await repository.deleteAnalyses(workspaceId, removals, tx)
        for (const issueId of issues) {
          await restoreRetainedIssue(workspaceId, issueId, tx)
        }
      }
      let updated = false
      for (const [id, sources] of replacements) {
        const row = current.get(id)
        // Immutable history may be removed even if a newer episode window arrived.
        if (row && row.sourceRevision === byId.get(id)?.sourceRevision) {
          await this.refreshSources(row, tx, sources, true)
          updated = true
        }
      }
      return removals.length > 0 || updated
    })
    if (dirty) {
      await this.invalidateIntelligence(workspaceId, [
        ...new Set(episodes.map((row) => row.conversationId)),
      ])
    }
  }

  /**
   * Bounded, repeatable retention scan. A failed acceptance is retried by its
   * own job, never recovered by scanning messages.
   */
  async reconcileStorage() {
    const errors: unknown[] = []
    for (const setting of await repository.recoverySettings()) {
      let retentionCursor = setting.retentionCursor
      const recordFailure = (error: unknown) => {
        logger.warn(
          { workspaceId: setting.workspaceId, err: normalizeError(error) },
          "Conversation intelligence storage scan failed",
        )
        errors.push(error)
      }
      try {
        const analyses = await repository.retentionPage(
          setting.workspaceId,
          retentionCursor,
        )
        if (analyses.length) {
          await this.reconcileAnalyses(setting.workspaceId, analyses)
        }
        await repository.locked(setting.workspaceId, (tx) =>
          customerIssueRepository.pruneOrphans(setting.workspaceId, tx),
        )
        retentionCursor =
          analyses.length === 50 ? (analyses.at(-1)?.id ?? null) : null
      } catch (error) {
        recordFailure(error)
      }
      // Rotate workspaces on every attempt. The cursor advances only for a completed page.
      await repository
        .checkpoint(
          setting.workspaceId,
          setting.version,
          {
            retentionCursor,
            reconciledAt: new Date(),
          },
          setting.reconciledAt,
        )
        .catch(recordFailure)
    }
    if (errors.length) {
      throw new AggregateError(
        errors,
        "Conversation intelligence storage scan failed",
      )
    }
  }

  async dueJobs() {
    for (const candidate of await repository.expired()) {
      await this.recoverLease(candidate).catch((error) =>
        logger.warn(
          {
            err: normalizeError(error),
            workspaceId: candidate.workspaceId,
            episodeId: candidate.id,
          },
          "Lease recovery failed",
        ),
      )
    }
    return this.schedule(await repository.due())
  }

  /**
   * The workspace's next due episodes for its free analysis slots: called when
   * an analysis ends, so a backlog drains without waiting for the schedule.
   */
  async nextDue(workspaceId: string) {
    const free =
      CI_MAX_WORKSPACE_LEASES - (await repository.activeLeaseCount(workspaceId))
    if (free <= 0) {
      return []
    }
    return this.schedule(await repository.due(free, workspaceId))
  }

  private async schedule(rows: Awaited<ReturnType<typeof repository.due>>) {
    const jobs: IntelligenceJob[] = []
    for (const { episode } of rows) {
      try {
        const batch = await this.sourceBatch(
          episode.workspaceId,
          episode.sources,
        )
        const replacement = await this.changedSources(episode, batch)
        const job = await repository.locked(episode.workspaceId, async (tx) => {
          const found = await repository.episode(
            episode.workspaceId,
            episode.id,
            tx,
          )
          if (
            !found ||
            found.sourceRevision !== episode.sourceRevision ||
            found.jobState === "completed" ||
            found.jobState === "invalidated" ||
            (found.processingSnapshot &&
              Date.parse(found.processingSnapshot.until) > Date.now())
          ) {
            return null
          }
          const current = await this.refreshSources(found, tx, replacement)
          if (
            current.jobState === "invalidated" ||
            !hasCustomerSource(current.sources)
          ) {
            return null
          }
          const setting = await repository.settings(episode.workspaceId, tx)
          if (
            !setting?.enabled ||
            current.activationVersion !== setting.activationVersion
          ) {
            return null
          }
          if (current.settingsVersion === setting.version) {
            return current.attempts >= CI_MAX_ATTEMPTS
              ? null
              : this.toJob(current)
          }
          // Reconcile the tuple and timer. New settings may fix what spent the
          // budget, so a spent one starts again; one still in use is kept.
          const dueAt = new Date(
            current.lastEligibleAt.getTime() + setting.idleSeconds * 1000,
          )
          const updated = await repository.updateEpisode(
            episode.workspaceId,
            episode.id,
            {
              settingsVersion: setting.version,
              dueAt,
              autoDueAt: dueAt,
              attempts:
                current.attempts >= CI_MAX_ATTEMPTS ? 0 : current.attempts,
              manualRequest: null,
              processingSnapshot: null,
              errorCode: null,
              jobState: "pending",
            },
            tx,
          )
          return this.toJob(updated)
        })
        if (job) {
          jobs.push(job)
        }
      } catch (error) {
        logger.warn(
          {
            err: normalizeError(error),
            workspaceId: episode.workspaceId,
            episodeId: episode.id,
          },
          "Conversation analysis scheduling failed",
        )
      }
    }
    return jobs
  }
}
export const conversationIntelligenceService =
  new ConversationIntelligenceService()
