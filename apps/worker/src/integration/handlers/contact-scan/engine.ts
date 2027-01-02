import { contactScanService, workspaceService } from "@chatbotx.io/business"
import {
  CONTACT_SCAN_ERRORS,
  CONTACT_SCAN_MAX_DISCOVERY_PAGES,
  CONTACT_SCAN_MAX_PAGES,
  readContactScanCheckpoint,
} from "@chatbotx.io/business/contact-scan"
import { logProviderError } from "@chatbotx.io/business/error-log"
import { sanitizePublicText } from "@chatbotx.io/business/errors"
import type { CoexistRunWriteGuard } from "@chatbotx.io/database/repositories"
import type { CoexistSyncRunModel } from "@chatbotx.io/database/types"
import { isContactScanChannel } from "@chatbotx.io/utils/channel"
import {
  buildContactScanPageJobId,
  IntegrationJobAction,
  type IntegrationJobContactScan,
  integrationQueue,
} from "@chatbotx.io/worker-config"
import { logger } from "../../../lib/logger"
import { filterConversationWindow } from "../coexist/conversation-window"
import type { ContactScanErrorClassification } from "./adapter"
import { contactScanAdapters } from "./adapter"
import {
  type BatchWalkDeps,
  emptyCheckpoint,
  importPageContacts,
  listNextPage,
  type WalkState,
  walkDiscoveryPage,
} from "./batch-walk"
import { CONTACT_SCAN_PACING, resolveScanPacing } from "./pacing"

type ContinuationInput = {
  runId: string
  workspaceId: string
  /** `run.attempts` at claim: part of the job id, so a retry is a distinct job. */
  attempts: number
  pageNumber: number
  expect: CoexistRunWriteGuard
  delayMs: number
  /** Set when the next chunk's page number may already have been used (a same-page retry, a restarted walk): its job id must be unique. */
  retriesSamePage: boolean
  /** Writes `attempts = 1` with the release (a wait that is not a failure). */
  resetAttempts?: boolean
}

/**
 * Releases the claim (the run stays `running`) and queues the next chunk after
 * `delayMs`. A wait is always a delayed job, never a sleep inside the worker, so
 * a rate-limited scan holds no worker slot. If the job cannot be queued the run
 * is reopened for the sweeper.
 */
const scheduleContinuation = async (
  input: ContinuationInput,
): Promise<void> => {
  const { runId, workspaceId } = input
  const yieldRows = await contactScanService.yieldForContinuation({
    runId,
    expect: input.expect,
    attempts: input.resetAttempts ? 1 : undefined,
  })
  if (yieldRows === 0) {
    logger.warn({ runId }, "[contact-scan] yield lost the claim — abandoning")
    return
  }
  try {
    await integrationQueue.add(
      IntegrationJobAction.contactScan,
      {
        type: IntegrationJobAction.contactScan,
        data: { runId, workspaceId },
      },
      {
        jobId: buildContactScanPageJobId({
          runId,
          attempts: input.attempts,
          pageNumber: input.pageNumber + 1,
          generation: input.retriesSamePage ? Date.now() : undefined,
        }),
        delay: input.delayMs,
        attempts: 1,
        removeOnComplete: true,
        // A failed job keeps its id reserved; do not keep it forever.
        removeOnFail: { count: 100 },
      },
    )
    logger.info(
      { runId, pageNumber: input.pageNumber, delayMs: input.delayMs },
      "[contact-scan] chunk done — continuation enqueued",
    )
  } catch (error) {
    logger.error(
      { err: error, runId },
      "[contact-scan] continuation enqueue failed — reopening for the sweeper",
    )
    await contactScanService.reopenReleased({ runId })
  }
}

type ClassificationInput = {
  run: CoexistSyncRunModel
  workspaceId: string
  pageNumber: number
  expect: CoexistRunWriteGuard
  /** Sanitized fallback text, used only by `unknown`. */
  message: string
  /** How long a rate-limited scan must wait, from the provider's headers. */
  waitMs: number
}

/**
 * Terminal/retry handler per `adapter.classifyError` outcome — a table, never
 * an if/else chain, so the compiler catches a missing arm if the union grows.
 */
const CLASSIFICATION_HANDLERS: Record<
  ContactScanErrorClassification,
  (input: ClassificationInput) => Promise<unknown>
> = {
  // Wait through the queue and retry the SAME page (the failed page was never
  // persisted, so the saved cursor still points at it). A rate limit is not a
  // failure and the provider answered, so the count goes back to a single
  // attempt: left high, the sweeper would terminalize the released run during
  // a long wait (it is idle for more than 10 minutes).
  rateLimited: ({ run, workspaceId, pageNumber, expect, waitMs }) =>
    scheduleContinuation({
      runId: run.id,
      workspaceId,
      attempts: run.attempts,
      resetAttempts: true,
      pageNumber,
      expect,
      delayMs: waitMs,
      retriesSamePage: true,
    }),
  // Transient (network, 5xx): back to the sweeper, or failed on the last try.
  retryable: ({ run, expect }) =>
    contactScanService.retryOrFail({ runId: run.id, expect }),
  tokenInvalid: ({ run, expect }) =>
    contactScanService.finish({
      runId: run.id,
      status: "failed",
      currentError: CONTACT_SCAN_ERRORS.tokenInvalid,
      expect,
    }),
  graphPermission: ({ run, expect }) =>
    contactScanService.finish({
      runId: run.id,
      status: "failed",
      currentError: CONTACT_SCAN_ERRORS.graphPermission,
      expect,
    }),
  unknown: ({ run, expect, message }) =>
    contactScanService.finish({
      runId: run.id,
      status: "failed",
      currentError: sanitizePublicText(message),
      expect,
    }),
}

/**
 * Runs one budgeted chunk of an Automatic Customer Scan run. Claims the run,
 * resolves its channel adapter, walks conversation pages newest → oldest
 * (frontier/ceiling-windowed, same as coexist), bulk-imports contacts, and
 * either finishes the run, yields a continuation, or hands it back to the
 * scheduler for retry — see `docs/plans/2026-09-09-automatic-contact-scan.md`
 * §4 for the full protocol this implements.
 */
export const runContactScan = async (
  data: IntegrationJobContactScan["data"],
): Promise<void> => {
  const { runId, workspaceId } = data
  const jobStart = Date.now()

  // Step 1 — claim (type-scoped: only ever claims a `type='contact_scan'`
  // row). A misrouted job pointing at a coexist row claims nothing.
  const run = await contactScanService.claim({ runId })
  if (!run) {
    logger.warn({ runId }, "[contact-scan] claim lost — abandoning")
    return
  }
  if (run.workspaceId !== workspaceId) {
    logger.warn(
      { runId, workspaceId, rowWorkspaceId: run.workspaceId },
      "[contact-scan] workspaceId mismatch between payload and run — refusing",
    )
    return
  }

  const expect: CoexistRunWriteGuard = {
    status: "running",
    claimToken: run.claimToken,
  }

  // Step 2 — resolve the channel adapter + its workspace-scoped context.
  if (!isContactScanChannel(run.channel)) {
    await contactScanService.finish({
      runId,
      status: "failed",
      currentError: CONTACT_SCAN_ERRORS.channelUnsupported,
      expect,
    })
    return
  }
  const adapter = contactScanAdapters[run.channel]

  // Setup calls that hit the DB/provider before the walk has a claim-scoped
  // `try` around it (the walk loop's own `try` starts below). A THROW here
  // (transient DB/service error) must not leave the row `status='running'`
  // with a fresh heartbeat — the sweeper would then skip it for ~1h. Reset
  // for a bounded retry instead (capped by `CONTACT_SCAN_MAX_ATTEMPTS`). A
  // `null` context is a DEFINITIVE "integration gone" outcome, not a throw —
  // it keeps finishing the run as `failed` below, same as before.
  let context: Awaited<ReturnType<typeof adapter.loadContext>>
  let workspace: Awaited<ReturnType<typeof workspaceService.find>>
  try {
    context = await adapter.loadContext({
      workspaceId,
      integrationId: run.integrationId,
    })
    workspace = await workspaceService.find({ where: { id: workspaceId } })
  } catch (error) {
    logger.error(
      { err: error, runId },
      "[contact-scan] setup (loadContext/workspaceService.find) threw — retrying",
    )
    await contactScanService.retryOrFail({ runId, expect })
    return
  }

  if (!context) {
    await contactScanService.finish({
      runId,
      status: "failed",
      currentError: CONTACT_SCAN_ERRORS.integrationUnavailable,
      expect,
    })
    return
  }

  // Discovery (phone and email from messages) is on for a run whose counters
  // are set. A run created without them (by an older builder, or before any
  // worker turned it on) is switched on here, in one claim-fenced write, only
  // while it has not started: it then has nothing imported yet. One that
  // already walked pages with NULL counters (an older worker) keeps the plain
  // walk, so a deploy of builder and worker in either order is safe, except
  // a run an old worker takes over after this worker turned discovery on (see
  // docs/contact-scan.md, "The one window left").
  let discoveryEnabled = run.phoneFilledCount != null
  const notStarted =
    run.currentPageNumber === 0 &&
    run.resumeCursor == null &&
    run.progressCheckpoint == null
  if (!discoveryEnabled && notStarted) {
    let enabledRows: number
    try {
      enabledRows = await contactScanService.enableDiscovery({ runId, expect })
    } catch (error) {
      logger.error(
        { err: error, runId },
        "[contact-scan] enabling discovery threw — retrying",
      )
      await contactScanService.retryOrFail({ runId, expect })
      return
    }
    if (enabledRows === 0) {
      logger.warn(
        { runId },
        "[contact-scan] claim lost while enabling discovery — abandoning",
      )
      return
    }
    discoveryEnabled = true
  }

  // Step 3 — chunk state.
  const ownerId = workspace?.ownerId
  const walk: WalkState = {
    cursor: run.resumeCursor ?? undefined,
    pageNumber: run.currentPageNumber,
    oldestProcessed: run.lastSyncedAt,
    pagesInChunk: 0,
    // Only the FIRST page fetch of this chunk may trigger the
    // rejected-resume-cursor recovery (clear + restart from page 1); every
    // later page failure goes straight to the outer error classification.
    cursorRecoveryAvailable: Boolean(run.resumeCursor),
    // After a cursor restart the page numbers count again from 1, so a later
    // continuation id could equal one used earlier in this run.
    walkRestarted: false,
    checkpoint: emptyCheckpoint(),
  }
  let continueLater = false
  let abandoned = false

  // A wait the pacing asked for after a page.
  let nextChunkDelayMs: number = CONTACT_SCAN_PACING.chunkGapMs

  // The same ~2.5M-conversation ceiling, counted in the pages this run lists.
  const maxPages = discoveryEnabled
    ? CONTACT_SCAN_MAX_DISCOVERY_PAGES
    : CONTACT_SCAN_MAX_PAGES
  const pacing = { waitMs: 0 }
  // A wait or the chunk deadline in the middle of a batch continues the SAME page.
  let yieldedSamePage = false
  const batchDeps: BatchWalkDeps = {
    adapter,
    context,
    runId,
    workspaceId,
    expect,
    defaultCountry: workspace?.targetCountry ?? null,
    deadline: jobStart + CONTACT_SCAN_PACING.chunkBudgetMs,
    frontier: run.lastSyncedAt,
    ceiling: run.scanFromAt,
    pacing,
    ownerId,
  }

  try {
    if (discoveryEnabled && run.progressCheckpoint != null) {
      walk.checkpoint = readContactScanCheckpoint(run.progressCheckpoint)
    }
    while (true) {
      // Runaway guard (v1 ported its own hard lookback cap): bound the total
      // number of pages a single run may walk across every chunk
      // continuation, so a `scanFromAt` far in the past against a huge inbox
      // can't turn into unbounded Graph calls / DB writes. Checked BEFORE the
      // chunk-budget check so a run that is already at the ceiling stops with
      // a clear reason instead of silently yielding one more continuation.
      if (walk.pageNumber >= maxPages) {
        logger.warn(
          { runId, pageNumber: walk.pageNumber },
          "[contact-scan] hit CONTACT_SCAN_MAX_PAGES — stopping as partial",
        )
        await contactScanService.finish({
          runId,
          status: "partial",
          currentError: CONTACT_SCAN_ERRORS.scanLimitReached,
          expect,
        })
        return
      }

      // A chunk is a few pages (not the whole budget), so a big inbox is walked
      // as a steady trickle of short jobs rather than one long burst.
      if (
        walk.pagesInChunk >= CONTACT_SCAN_PACING.chunkMaxPages ||
        Date.now() - jobStart >= CONTACT_SCAN_PACING.chunkBudgetMs
      ) {
        continueLater = true
        break
      }

      if (discoveryEnabled) {
        const outcome = await walkDiscoveryPage(batchDeps, walk)
        if (outcome.kind === "stopped") {
          return
        }
        if (outcome.kind === "abandoned") {
          abandoned = true
          break
        }
        if (outcome.kind === "later") {
          nextChunkDelayMs = outcome.delayMs
          yieldedSamePage = outcome.samePage
          continueLater = true
          break
        }
        continue
      }

      const listed = await listNextPage(batchDeps, walk)
      if (listed.kind === "abandoned") {
        abandoned = true
        break
      }
      if (listed.kind === "restarted") {
        continue
      }
      const { page } = listed

      const filtered = filterConversationWindow({
        items: page.entries,
        getUpdatedAt: (entry) => entry.updatedAt,
        frontier: run.lastSyncedAt,
        ceiling: run.scanFromAt,
        currentOldest: walk.oldestProcessed,
      })

      // Core import call, fenced on its own: a throw here means nothing for
      // this page was durably persisted as "processed" yet, so the ONLY safe
      // move is to retry the SAME page from the last-good `resumeCursor` —
      // never advance `cursor`/`page.after` past contacts we never actually
      // imported. `importPageContacts` hands the run back to the scheduler
      // (`retryOrFail`) on a throw, which re-fetches this exact page next time.
      let pageResult: Awaited<ReturnType<typeof importPageContacts>> = null
      if (filtered.itemsToProcess.length > 0) {
        pageResult = await importPageContacts(batchDeps, {
          contacts: filtered.itemsToProcess.map((entry) => entry.contact),
          pageNumber: walk.pageNumber,
        })
        if (!pageResult) {
          return
        }
      }

      walk.oldestProcessed = filtered.oldestProcessed

      const writeRows = await contactScanService.incrementProgress({
        runId,
        increments: {
          currentScan: filtered.itemsToProcess.length,
          importedContactCount: pageResult?.importedContacts ?? 0,
          skippedCount: pageResult?.skippedContacts ?? 0,
        },
        fields: {
          lastSyncedAt: walk.oldestProcessed,
          resumeCursor: page.after ?? null,
          currentPageNumber: walk.pageNumber,
          currentStep: `page ${walk.pageNumber} processed (${filtered.itemsToProcess.length} in window)`,
          currentError: null,
          // A finished page ends any run of failures. `attempts` counts the
          // sweeper's picks, so a claim that is running counts as 1; reset to
          // that (not 0) so the 5th consecutive failure fails the run, exactly
          // like a fresh one.
          attempts: 1,
          lastHeartbeatAt: new Date(),
        },
        expect,
      })
      if (writeRows === 0) {
        abandoned = true
        break
      }

      walk.cursor = page.after
      if (!(walk.cursor && !filtered.stopAll)) {
        break
      }

      // High usage or a provider wait: stop here and continue after the wait,
      // as a delayed job (never a sleep in the worker).
      const pacingWaitMs = resolveScanPacing({ signal: page.usageSignal })
      if (pacingWaitMs > 0) {
        nextChunkDelayMs = pacingWaitMs
        continueLater = true
        break
      }
    }

    if (abandoned) {
      logger.warn(
        { runId },
        "[contact-scan] claim taken over mid-chunk — abandoning",
      )
      return
    }

    if (continueLater) {
      await scheduleContinuation({
        runId,
        workspaceId,
        attempts: run.attempts,
        pageNumber: walk.pageNumber,
        expect,
        delayMs: nextChunkDelayMs,
        retriesSamePage: walk.walkRestarted || yieldedSamePage,
        resetAttempts: yieldedSamePage,
      })
      return
    }

    // Walk finished (no cursor left, or the ceiling was reached). A page
    // whose import throws now retries the SAME page via `retryOrFail`
    // instead of counting a failure and moving on, so reaching this
    // point always means every page in the walk imported — always
    // `succeeded`. The only remaining `partial` outcome is the
    // `CONTACT_SCAN_MAX_PAGES` page-budget cap above, which finishes
    // directly with a hardcoded `partial` status and never reaches here.
    await contactScanService.finish({ runId, status: "succeeded", expect })
    logger.info({ runId, status: "succeeded" }, "[contact-scan] run complete")
  } catch (error) {
    logger.error({ err: error, runId }, "[contact-scan] fatal error")
    await logProviderError({ provider: adapter.provider, workspaceId, error })

    const classification = adapter.classifyError({ error, context })
    const message =
      error instanceof Error ? error.message : "Unknown contact scan error"
    await CLASSIFICATION_HANDLERS[classification]({
      run,
      workspaceId,
      pageNumber: walk.pageNumber,
      expect,
      message,
      waitMs: resolveScanPacing({
        signal: adapter.readBackoff({ error, context }),
        rateLimited: classification === "rateLimited",
      }),
    })
  }
}
