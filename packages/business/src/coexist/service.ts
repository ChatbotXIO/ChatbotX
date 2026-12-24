import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import type { CoexistRunType } from "@chatbotx.io/database/partials"
import {
  type CoexistChannel,
  type CoexistIntegrationRow,
  type CoexistRunCreateInput,
  type CoexistRunProgressInput,
  type CoexistRunStatus,
  type CoexistRunWriteGuard,
  type CoexistTriggerSource,
  coexistSyncRunRepository,
  contactSyncRunRepository,
  type IncrementProgressCounters,
  type PickedCoexistRun,
  type PullCoexistChannel,
} from "@chatbotx.io/database/repositories"
import type { CoexistSyncRunModel } from "@chatbotx.io/database/types"
import { IntegrationJobAction } from "@chatbotx.io/worker-config"
import { BaseService } from "../base.service"
import {
  COEXIST_HISTORY_TIMEOUT_ERROR,
  WHATSAPP_COEXIST_HISTORY_WINDOW_MS,
} from "./history-window"

export type CoexistEnableInput = {
  workspaceId: string
  integrationId: string
  channel: CoexistChannel
  triggerSource?: CoexistTriggerSource
  /** When false (the default), coexist-synced history advances
   *  `Conversation.aiContextLastMessageId` so the AI ignores it; when true,
   *  the AI reads the synced history. Written only on enable — `disable`
   *  never touches the column. */
  aiReadsSyncedHistory?: boolean
}

export type CoexistEnableResult =
  | { success: true; runId: string }
  | { success: false; reason: "not_found" }
  /**
   * The page's contacts are still importing and a history sync is queued behind
   * them: the two never run together (the import hands off when it ends).
   */
  | { success: false; reason: "contact_import_running" }

export type CoexistDisableResult =
  | { success: true }
  | { success: false; reason: "not_found" }

export type CoexistJobStrategy =
  | {
      mode: "pull"
      action:
        | typeof IntegrationJobAction.coexistMessengerSync
        | typeof IntegrationJobAction.coexistInstagramSync
    }
  | {
      mode: "buffered"
      action: typeof IntegrationJobAction.coexistWhatsappFlush
    }
  | {
      /**
       * No job: the account's message listener (one process holds it) claims
       * and drives the run, because only its socket can ask Zalo for old
       * messages. The scheduler never picks these runs.
       */
      mode: "listener"
    }

export const coexistJobStrategies = {
  messenger: {
    mode: "pull",
    action: IntegrationJobAction.coexistMessengerSync,
  },
  instagram: {
    mode: "pull",
    action: IntegrationJobAction.coexistInstagramSync,
  },
  whatsapp: {
    mode: "buffered",
    action: IntegrationJobAction.coexistWhatsappFlush,
  },
  zaloPersonal: { mode: "listener" },
  // TikTok keeps the history on its servers, but the listener still drives
  // the run: one run per account at a time, through the account's own proxy.
  tiktokPersonal: { mode: "listener" },
} satisfies Record<CoexistChannel, CoexistJobStrategy>

/** Channels the scheduler must leave alone (`pickDueRuns.excludeChannels`). */
export const LISTENER_DRIVEN_COEXIST_CHANNELS = (
  Object.entries(coexistJobStrategies) as [CoexistChannel, CoexistJobStrategy][]
)
  .filter(([, strategy]) => strategy.mode === "listener")
  .map(([channel]) => channel)

class CoexistService extends BaseService {
  /**
   * Turns coexist on for an integration and opens its history run (or reuses
   * the live one). `tx` joins a caller-owned transaction (the contact-import
   * handoff does this under its own integration lock); without it the call
   * opens its own. A refusal is a result, never a throw, so it cannot poison
   * the caller's transaction, and every guard runs before the switch is set,
   * so a refusal never leaves coexist on without a run.
   */
  async enable(
    input: CoexistEnableInput,
    tx?: DatabaseClient,
  ): Promise<CoexistEnableResult> {
    return tx
      ? await this.enableIn(input, tx)
      : await db.transaction((own) => this.enableIn(input, own))
  }

  private async enableIn(
    input: CoexistEnableInput,
    tx: DatabaseClient,
  ): Promise<CoexistEnableResult> {
    const integration =
      await coexistSyncRunRepository.findIntegrationForCoexist({ ...input, tx })
    if (!integration) {
      return { success: false, reason: "not_found" }
    }

    // The integration row is locked to the commit: a connect-import start and
    // a follow-up handoff take the same lock before they look at a live
    // history run, so exactly one of them gets in. Every guard runs before the
    // switch is set, so a refusal never leaves coexist on without a run.
    await coexistSyncRunRepository.lockIntegration({ ...input, tx })

    // A page whose contacts are still importing, with a history sync queued
    // behind them, hands off by itself when the import ends.
    const open = await contactSyncRunRepository.findOpenItemForInbox(
      { workspaceId: input.workspaceId, inboxId: integration.inboxId },
      tx,
    )
    if (open?.followUpCoexist) {
      return { success: false, reason: "contact_import_running" }
    }

    await coexistSyncRunRepository.setIntegrationCoexistEnabled({
      ...input,
      enabled: true,
      tx,
    })

    // Reuse a run that is still alive rather than opening a second one.
    // `CoexistSyncRun_integration_init_uq` only dedups `init`, so without
    // this a user re-confirming the popup while a WhatsApp run is parked in
    // `waiting` got two live runs: the buffer flush picks the newest and the
    // older one lingers until the 24h timeout closes it `partial`.
    const liveRun = await coexistSyncRunRepository.findLiveRun({
      integrationId: input.integrationId,
      channel: input.channel,
      tx,
    })
    if (liveRun) {
      return { success: true, runId: liveRun.id }
    }

    const run = await coexistSyncRunRepository.createRun({
      workspaceId: input.workspaceId,
      integrationId: input.integrationId,
      channel: input.channel,
      triggerSource: input.triggerSource ?? "popup-enable",
      tx,
    })
    return { success: true, runId: run.id }
  }

  /**
   * Turns coexist off and fails the live runs. `tx` joins a caller-owned
   * transaction (a revoke does both with its status change); `currentError`
   * is what the failed runs show.
   */
  async disable(input: {
    workspaceId: string
    integrationId: string
    channel: CoexistChannel
    currentError?: string
    tx?: DatabaseClient
  }): Promise<CoexistDisableResult> {
    const { currentError = "Coexist disabled", tx: callerTx, ...ref } = input
    const run = async (tx: DatabaseClient): Promise<CoexistDisableResult> => {
      const integration =
        await coexistSyncRunRepository.setIntegrationCoexistEnabled({
          ...ref,
          enabled: false,
          tx,
        })

      if (!integration) {
        return { success: false, reason: "not_found" } as const
      }

      await coexistSyncRunRepository.tearDownActiveRunsForIntegration({
        channel: ref.channel,
        integrationId: ref.integrationId,
        currentError,
        tx,
      })

      return { success: true } as const
    }

    return callerTx ? await run(callerTx) : await db.transaction(run)
  }

  async tearDownForIntegration(input: {
    workspaceId: string
    integrationId: string
    channel: CoexistChannel
    currentError: string
    tx?: DatabaseClient
  }): Promise<void> {
    await coexistSyncRunRepository.tearDownActiveRunsForIntegration(input)
  }

  /**
   * `type` has no default — see `PickDueRunsInput.type` on the repository —
   * so this coexist-only service always passes `"coexist"` explicitly, the
   * same discipline the caller (`scanCoexistRuns`) is required to follow.
   */
  markMaxAttemptsFailed(input: {
    type: CoexistRunType
    maxAttempts: number
  }): Promise<void> {
    return coexistSyncRunRepository.markMaxAttemptsFailed(input)
  }

  /** Never picks a listener-driven channel's runs (see `coexistJobStrategies`). */
  pickDueRuns(input: {
    type: CoexistRunType
    batchSize: number
    maxAttempts: number
  }): Promise<PickedCoexistRun[]> {
    return coexistSyncRunRepository.pickDueRuns({
      ...input,
      excludeChannels: LISTENER_DRIVEN_COEXIST_CHANNELS,
    })
  }

  /**
   * Claims a run for this worker and mints a fresh ownership token, returned on
   * the row as `claimToken`. Pass it back in the `expect` guard of every later
   * write so a worker whose claim was taken over cannot keep writing.
   *
   * `fromStatuses` defaults to the pull channels' `init | running`; the
   * WhatsApp flush passes `LIVE_RUN_STATUSES` so a run parked in `waiting` is
   * claimable too.
   */
  claimRunWithNewToken(input: {
    runId: string
    fromStatuses?: CoexistRunStatus[]
  }): Promise<CoexistSyncRunModel | null> {
    return coexistSyncRunRepository.claimRunWithNewToken(input)
  }

  /** See the repository: runs a listener-driven channel's holder should drive. */
  findClaimableRunsForIntegrations(input: {
    channel: CoexistChannel
    integrationIds: string[]
  }): Promise<
    Pick<CoexistSyncRunModel, "id" | "integrationId" | "workspaceId">[]
  > {
    return coexistSyncRunRepository.findClaimableRunsForIntegrations(input)
  }

  findRunById(input: { runId: string }): Promise<CoexistSyncRunModel | null> {
    return coexistSyncRunRepository.findRunById(input)
  }

  /**
   * Newest run for this integration that is still alive
   * (`init | running | waiting`). The WhatsApp flush uses it when the job
   * payload carries no `runId` (webhook-driven enqueues omit it).
   */
  findLiveRun(input: {
    integrationId: string
    channel: CoexistChannel
  }): Promise<CoexistSyncRunModel | null> {
    return coexistSyncRunRepository.findLiveRun(input)
  }

  findLatestRun(input: {
    workspaceId: string
    integrationId: string
    channel: CoexistChannel
  }): Promise<CoexistSyncRunModel | null> {
    return coexistSyncRunRepository.findLatestRun(input)
  }

  findIntegrationForCoexist(input: {
    workspaceId: string
    integrationId: string
    channel: CoexistChannel
    tx?: DatabaseClient
  }): Promise<CoexistIntegrationRow | null> {
    return coexistSyncRunRepository.findIntegrationForCoexist(input)
  }

  /** @returns rows written — 0 means the `expect` guard did not hold. */
  updateProgress(input: CoexistRunProgressInput): Promise<number> {
    return coexistSyncRunRepository.updateProgress(input)
  }

  /**
   * Hands a run back to the scheduler after a TRANSIENT failure: `init` with a
   * fresh heartbeat, counters and pending patches preserved, `finishedAt`
   * untouched. Never terminalizes — `pickDueRuns` + `markMaxAttemptsFailed`
   * own the eventual `failed`.
   */
  resetForRetry(input: {
    runId: string
    currentError: string
    fields?: CoexistRunProgressInput["fields"]
    expect?: CoexistRunWriteGuard
  }): Promise<number> {
    return coexistSyncRunRepository.updateProgress({
      runId: input.runId,
      fields: {
        ...input.fields,
        status: "init",
        currentError: input.currentError,
        lastHeartbeatAt: new Date(),
      },
      expect: input.expect,
    })
  }

  markFailed(input: {
    runId: string
    currentError: string
    expect?: CoexistRunWriteGuard
  }): Promise<number> {
    return coexistSyncRunRepository.markFailed(input)
  }

  markPartial(input: {
    runId: string
    currentError?: string
    expect?: CoexistRunWriteGuard
  }): Promise<number> {
    return coexistSyncRunRepository.markPartial(input)
  }

  markSucceeded(input: {
    runId: string
    expect?: CoexistRunWriteGuard
  }): Promise<number> {
    return coexistSyncRunRepository.markSucceeded(input)
  }

  findResumeCeiling(input: {
    integrationId: string
    channel: PullCoexistChannel
    currentRunId: string
  }): Promise<Date | null> {
    return coexistSyncRunRepository.findResumeCeiling(input)
  }

  createRun(input: CoexistRunCreateInput): Promise<CoexistSyncRunModel> {
    return coexistSyncRunRepository.createRun(input)
  }

  /**
   * WhatsApp-only recovery: a run parked in `waiting` that has staging rows
   * again goes back to `init` (without burning an attempt) so the normal
   * pick/enqueue path drains it.
   */
  reviveWaitingRunsWithPendingStaging(input: {
    batchSize: number
  }): Promise<PickedCoexistRun[]> {
    return coexistSyncRunRepository.reviveWaitingRunsWithPendingStaging(input)
  }

  /**
   * WhatsApp-only recovery: a run that waited past Meta's history window with
   * nothing left to drain is closed as `partial` + `history_timeout`.
   */
  finalizeTimedOutWaitingRuns(input: {
    batchSize: number
    windowMs?: number
    currentError?: string
  }): Promise<{ id: string }[]> {
    return coexistSyncRunRepository.finalizeTimedOutWaitingRuns({
      batchSize: input.batchSize,
      windowMs: input.windowMs ?? WHATSAPP_COEXIST_HISTORY_WINDOW_MS,
      currentError: input.currentError ?? COEXIST_HISTORY_TIMEOUT_ERROR,
    })
  }

  /**
   * WhatsApp-only recovery: coexist-enabled integrations holding staging rows
   * with no live run left to drain them.
   */
  findStrandedCoexistWhatsappIntegrations(input: {
    limit: number
  }): Promise<{ integrationId: string; workspaceId: string }[]> {
    return coexistSyncRunRepository.findStrandedCoexistWhatsappIntegrations(
      input,
    )
  }

  findLastSyncedAt(input: {
    runId: string
  }): ReturnType<typeof coexistSyncRunRepository.findLastSyncedAt> {
    return coexistSyncRunRepository.findLastSyncedAt(input)
  }

  /**
   * Mirrors the repository's overloads by hand rather than
   * `Parameters<typeof coexistSyncRunRepository.incrementProgress>[0]` —
   * that utility type resolves to an overloaded function's LAST signature
   * only, which would have silently forced every coexist caller (none of
   * which pass `expect`) onto the `expect`-required overload.
   */
  incrementProgress(input: {
    runId: string
    increments: IncrementProgressCounters
    fields?: CoexistRunProgressInput["fields"]
    tx?: DatabaseClient
  }): Promise<undefined>
  incrementProgress(input: {
    runId: string
    increments: IncrementProgressCounters
    fields?: CoexistRunProgressInput["fields"]
    expect: CoexistRunWriteGuard
    tx?: DatabaseClient
  }): Promise<number>
  incrementProgress(input: {
    runId: string
    increments: IncrementProgressCounters
    fields?: CoexistRunProgressInput["fields"]
    expect?: CoexistRunWriteGuard
    tx?: DatabaseClient
  }): Promise<number | undefined> {
    return coexistSyncRunRepository.incrementProgress(input)
  }

  findInitState(input: {
    runId: string
  }): ReturnType<typeof coexistSyncRunRepository.findInitState> {
    return coexistSyncRunRepository.findInitState(input)
  }

  reclaimRunForRetry(input: {
    runId: string
    touchUpdatedAt: boolean
  }): Promise<CoexistSyncRunModel | null> {
    return coexistSyncRunRepository.reclaimRunForRetry(input)
  }

  findTerminalCounters(input: {
    runId: string
  }): ReturnType<typeof coexistSyncRunRepository.findTerminalCounters> {
    return coexistSyncRunRepository.findTerminalCounters(input)
  }
}

export const coexistService = new CoexistService()
