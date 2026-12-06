import {
  and,
  count,
  type DatabaseClient,
  db,
  desc,
  eq,
  ilike,
  isUniqueViolationError,
  type SQL,
} from "@chatbotx.io/database/client"
import type {
  ContactImportMeta,
  ConversionEventImportMeta,
} from "@chatbotx.io/database/partials"
import {
  fileContextTypes,
  fileStatuses,
  type ImportFormat,
  type ImportStatus,
  type ImportType,
  importStatuses,
  importTypes,
  MAX_ACTIVE_CONVERSION_EVENT_IMPORTS,
} from "@chatbotx.io/database/partials"
import { importRepository } from "@chatbotx.io/database/repositories"
import {
  fileModel,
  type ImportErrorSample,
  importModel,
} from "@chatbotx.io/database/schema"
import {
  getPaginationWithDefaults,
  likeContains,
  parseOrderBy,
} from "@chatbotx.io/database/utils"
import { inferImportFormat } from "@chatbotx.io/imports"
import { resolveImportFileFormat } from "@chatbotx.io/imports/file-validation"
import { getImportEntry } from "@chatbotx.io/imports/registry"
import { createId } from "@chatbotx.io/utils"
import { DefaultJobAction, defaultQueue } from "@chatbotx.io/worker-config"
import { BaseService } from "../base.service"
import { ChatbotXException, toPublicErrorMessage } from "../errors"
import { inboxService } from "../inbox/service"
import { logger } from "../logger"
import { selectConnectedDestination } from "../meta-conversions/destination"
import { ConversionEventImportError } from "../meta-conversions/import-error-table"
import { assertConversionImportSettings } from "../meta-conversions/import-settings"
import { isLiveJobState } from "../meta-conversions/send-queue"
import { workspaceService } from "../workspace/service"
import { resolveWorkspaceFreezeReasonById } from "../workspace-lifecycle/with-blocked-owner-guard"

const GENERIC_IMPORT_FAILURE =
  "The import failed. Please try again or contact support."

export type { ImportErrorSample } from "@chatbotx.io/database/schema"
export type ImportCounters = {
  processed: number
  success: number
  failed: number
}

const importListSelection = {
  id: importModel.id,
  workspaceId: importModel.workspaceId,
  userId: importModel.userId,
  fileId: importModel.fileId,
  fileName: fileModel.fileName,
  type: importModel.type,
  status: importModel.status,
  totalCount: importModel.totalCount,
  processedCount: importModel.processedCount,
  successCount: importModel.successCount,
  failedCount: importModel.failedCount,
  errorMessage: importModel.errorMessage,
  errorSample: importModel.errorSample,
  completedAt: importModel.completedAt,
  createdAt: importModel.createdAt,
  updatedAt: importModel.updatedAt,
}

const ACTIVE_PRODUCT_IMPORT_CONSTRAINT = "Import_products_active_idx"
const ACTIVE_CONVERSION_EVENT_IMPORT_CONSTRAINT =
  "Import_conversionEvents_active_idx"

/** An import untouched this long has no worker running it (progress flushes touch the row). */
export const CONVERSION_EVENT_IMPORT_STALE_AFTER_MS = 5 * 60 * 1000
const STALLED_IMPORTS_PER_SWEEP = 100
/**
 * How long a congested import waits before its next run. Short: the run holds no
 * worker slot meanwhile, and the claim is atomic, so the recovery sweep and this
 * delayed job can never both run the import.
 */
export const CONVERSION_EVENT_IMPORT_CONTINUATION_DELAY_MS = 90 * 1000

const enqueueRunImport = (
  importId: string,
  options?: { delayMs?: number; jobId?: string },
) =>
  defaultQueue.add(
    DefaultJobAction.runImport,
    {
      type: DefaultJobAction.runImport,
      data: { importId },
    },
    options && {
      delay: options.delayMs,
      jobId: options.jobId,
    },
  )

type StartConversionEventImportInput = {
  workspaceId: string
  userId: string | null
  fileId: string
  /** Omitted: the workspace's only connected destination. */
  destinationKey?: string
  /** `timezone` omitted: the workspace's own. */
  meta: Omit<ConversionEventImportMeta, "timezone"> & { timezone?: string }
}

class ImportService extends BaseService {
  async startContactImport(input: {
    workspaceId: string
    userId: string | null
    inboxId: string
    fileId: string
    meta: ContactImportMeta
    actor?: { ipAddress?: string; userAgent?: string }
  }): Promise<{ importId: string }> {
    const { workspaceId } = input
    const file = await db.query.fileModel.findFirst({
      where: { id: input.fileId, workspaceId },
    })
    if (!file) {
      throw new ChatbotXException(
        "File not found",
        "contactImportFileNotFound",
        404,
      )
    }
    if (
      file.contextType !== fileContextTypes.enum.import ||
      file.subType !== importTypes.enum.contacts
    ) {
      throw new ChatbotXException(
        "File is not a contacts import",
        "contactImportFileTypeInvalid",
      )
    }

    const format = inferImportFormat({
      mimeType: file.mimeType,
      fileName: file.fileName,
    })
    const contactsConfig = getImportEntry(importTypes.enum.contacts).config
    if (!(format && contactsConfig.acceptedFormats.includes(format))) {
      throw new ChatbotXException(
        "Unsupported file format",
        "contactImportUnsupportedFormat",
      )
    }

    const inbox = await inboxService.find({
      where: { id: input.inboxId, workspaceId },
    })
    if (!inbox) {
      throw new ChatbotXException(
        "Inbox not found",
        "contactImportInboxNotFound",
        404,
      )
    }

    const activeImport = await db.query.importModel.findFirst({
      where: {
        workspaceId,
        type: importTypes.enum.contacts,
        OR: [{ status: "pending" }, { status: "processing" }],
      },
      columns: { id: true },
    })
    if (activeImport) {
      throw new ChatbotXException(
        "An import is already in progress for this workspace. Please wait for it to complete.",
        "contactImportAlreadyRunning",
        409,
      )
    }

    const importId = createId()
    const meta = input.meta

    await db.transaction(async (tx) => {
      await tx
        .update(fileModel)
        .set({ status: fileStatuses.enum.uploaded, uploadedAt: new Date() })
        .where(
          and(
            eq(fileModel.id, file.id),
            eq(fileModel.workspaceId, workspaceId),
          ),
        )
      await tx.insert(importModel).values({
        userId: input.userId,
        id: importId,
        workspaceId,
        inboxId: input.inboxId,
        fileId: file.id,
        type: importTypes.enum.contacts,
        format,
        status: "pending",
        meta,
      })
    })

    const actor = input.actor
    await defaultQueue.add(DefaultJobAction.runImport, {
      type: DefaultJobAction.runImport,
      data: {
        importId,
        ipAddress: actor?.ipAddress,
        userAgent: actor?.userAgent,
      },
    })

    return { importId }
  }

  /**
   * Creates a conversion-events import for a destination of the workspace and
   * queues its run. The destination is resolved from `destinationKey` inside the
   * workspace (never taken as free text) and stored as the import's `inboxId`.
   * At most one live import per destination (the partial unique index) and
   * `MAX_ACTIVE_CONVERSION_EVENT_IMPORTS` per workspace (counted and inserted
   * under one advisory lock). A queue failure leaves the import pending: the
   * recovery sweep re-queues it.
   */
  async startConversionEventImport(
    input: StartConversionEventImportInput,
  ): Promise<{ importId: string }> {
    const file = await this.findFile(input)
    if (!file) {
      throw new ConversionEventImportError("fileNotFound")
    }
    const config = getImportEntry(importTypes.enum.conversionEvents).config
    const format = resolveImportFileFormat(config, file)
    if (file.subType !== importTypes.enum.conversionEvents || !format) {
      throw new ConversionEventImportError("fileTypeInvalid")
    }
    assertConversionImportSettings(input.meta)
    const destination = await selectConnectedDestination({
      workspaceId: input.workspaceId,
      destinationKey: input.destinationKey,
    })
    const meta: ConversionEventImportMeta = {
      ...input.meta,
      // A session start names a member, an API-token start has no user.
      startedVia: input.userId ? "member" : "api",
      timezone:
        input.meta.timezone ??
        (await workspaceService.findById({ id: input.workspaceId })).timezone,
    }

    const importId = createId()
    try {
      await db.transaction(async (tx) => {
        const active =
          await importRepository.lockAndCountActiveConversionEvents(
            input.workspaceId,
            tx,
          )
        if (active >= MAX_ACTIVE_CONVERSION_EVENT_IMPORTS) {
          throw new ConversionEventImportError("limitReached")
        }
        await tx
          .update(fileModel)
          .set({ status: fileStatuses.enum.uploaded, uploadedAt: new Date() })
          .where(
            and(
              eq(fileModel.id, file.id),
              eq(fileModel.workspaceId, input.workspaceId),
            ),
          )
        await importRepository.insert(
          {
            id: importId,
            workspaceId: input.workspaceId,
            userId: input.userId,
            inboxId: destination.inboxId,
            fileId: file.id,
            type: importTypes.enum.conversionEvents,
            format,
            status: importStatuses.enum.pending,
            meta,
            // Explicit: the column has no database default.
            resultSummary: {},
          },
          tx,
        )
      })
    } catch (error) {
      if (
        isUniqueViolationError(error, ACTIVE_CONVERSION_EVENT_IMPORT_CONSTRAINT)
      ) {
        throw new ConversionEventImportError("alreadyRunning")
      }
      throw error
    }

    try {
      await enqueueRunImport(importId)
    } catch (error) {
      logger.error(
        { err: error, importId },
        "Conversion import created but its run could not be queued; the recovery sweep re-queues it",
      )
    }
    return { importId }
  }

  /**
   * Asks a conversion-events import to stop. A pending one is cancelled at once;
   * a processing one ends between two batches, with the counters so far.
   */
  async requestCancel(input: {
    workspaceId: string
    importId: string
  }): Promise<{ status: "cancelled" | "cancelling" }> {
    const outcome = await importRepository.requestConversionEventsCancel(input)
    if (outcome) {
      return { status: outcome === "cancelled" ? "cancelled" : "cancelling" }
    }
    const row = await this.find({
      workspaceId: input.workspaceId,
      id: input.importId,
      type: importTypes.enum.conversionEvents,
    })
    if (!row) {
      throw new ConversionEventImportError("notFound")
    }
    throw new ConversionEventImportError("notCancellable")
  }

  /**
   * A run that stopped because the send queue is congested: hands the import back
   * (`pending`, or `cancelled` if a cancel came in) and queues a delayed run that
   * replays what is already stored. Nothing is parked: every row is stored and
   * queued by the run that has room for it.
   */
  async requeueCongestedConversionEventImport(input: {
    importId: string
    claimToken: string
  }): Promise<void> {
    const status = await importRepository.requeueProcessing(input)
    if (status === "pending") {
      await enqueueRunImport(input.importId, {
        delayMs: CONVERSION_EVENT_IMPORT_CONTINUATION_DELAY_MS,
      })
    }
  }

  /** Takes the run of a conversion-events import for this worker (see the repository: pending or stalled only). */
  claimConversionEventRun(
    input: Parameters<typeof importRepository.claimConversionEventsRun>[0],
  ): Promise<boolean> {
    return importRepository.claimConversionEventsRun(input)
  }

  /** Whether a conversion-events run must stop: a cancel was requested or the import is no longer this run's. */
  isConversionEventRunStopRequested(
    input: Parameters<typeof importRepository.isRunStopRequested>[0],
  ): Promise<boolean> {
    return importRepository.isRunStopRequested(input)
  }

  /** Writes the terminal state of a conversion-events run, only while it still owns the import; false when it does not. */
  finalizeConversionEventRun(
    input: Parameters<typeof importRepository.finalizeProcessing>[0],
  ): Promise<boolean> {
    return importRepository.finalizeProcessing(input)
  }

  /**
   * Re-queues the run of conversion-events imports no worker is running: a
   * pending one whose job was never queued or got lost, a processing one whose
   * worker died. A workspace that is frozen or blocked is skipped (its run would
   * only return). Safe to repeat: a run claims the import atomically and every
   * row is idempotent. Returns how many were re-queued.
   */
  async recoverStalledConversionEventImports(
    limit: number = STALLED_IMPORTS_PER_SWEEP,
  ): Promise<number> {
    const stalled = await importRepository.listStalledConversionEvents({
      olderThanMs: CONVERSION_EVENT_IMPORT_STALE_AFTER_MS,
      limit,
    })
    const active = new Map<string, Promise<boolean>>()
    const skipped: string[] = []
    let queued = 0
    for (const stalledImport of stalled) {
      let isActive = active.get(stalledImport.workspaceId)
      if (!isActive) {
        isActive = resolveWorkspaceFreezeReasonById(
          stalledImport.workspaceId,
        ).then(({ freezeReason }) => freezeReason === null)
        active.set(stalledImport.workspaceId, isActive)
      }
      if (await isActive) {
        // One job per stalled period: the id carries the row's last update, which a
        // run's claim moves, so sweeps inside one period (a backlogged queue) add
        // nothing and the next stall gets a fresh id. A finished job the queue still
        // retains under that id would swallow the add, so it is removed first.
        try {
          const jobId = `conversion-import-recover-${stalledImport.id}-${stalledImport.updatedAt.getTime()}`
          const earlier = await defaultQueue.getJob(jobId)
          if (earlier && isLiveJobState(await earlier.getState())) {
            continue
          }
          await earlier?.remove()
          await enqueueRunImport(stalledImport.id, { jobId })
          queued += 1
        } catch (err) {
          logger.warn(
            { err, importId: stalledImport.id },
            "Stalled conversion import could not be re-queued; the next sweep retries it",
          )
        }
      } else {
        skipped.push(stalledImport.id)
      }
    }
    // The oldest are listed first: rotate the skipped ones behind the rest, so a
    // frozen workspace's imports cannot fill the window run after run.
    await importRepository.touchStalled(skipped)
    return queued
  }

  async findForWorker(importId: string) {
    return await db.query.importModel.findFirst({
      where: { id: importId },
      with: { file: true },
    })
  }

  async findFile(input: { workspaceId: string; fileId: string }) {
    return await db.query.fileModel.findFirst({
      where: {
        id: input.fileId,
        workspaceId: input.workspaceId,
        contextType: "import",
      },
    })
  }

  async startProductImport(input: {
    workspaceId: string
    userId: string | null
    fileId: string
    /** Omitted: taken from the uploaded file. */
    format?: Extract<ImportFormat, "csv" | "xlsx">
    meta: typeof importModel.$inferInsert.meta
  }) {
    const file = await this.findFile(input)
    if (!file) {
      throw new ChatbotXException(
        "Product import file not found",
        "productImportFileNotFound",
        404,
      )
    }
    const config = getImportEntry("products").config
    const fileFormat = resolveImportFileFormat(config, file)
    if (file.subType !== "products" || !fileFormat) {
      throw new ChatbotXException(
        "Product import file type is invalid",
        "productImportFileTypeInvalid",
        422,
      )
    }
    if (input.format && fileFormat !== input.format) {
      throw new ChatbotXException(
        "Product import format does not match the uploaded file",
        "productImportFormatMismatch",
        422,
      )
    }
    const active = await db.query.importModel.findFirst({
      where: {
        workspaceId: input.workspaceId,
        type: "products",
        status: { in: ["pending", "processing"] },
      },
      columns: { id: true },
    })
    if (active) {
      throw new ChatbotXException(
        "A product import is already running",
        "productImportAlreadyRunning",
        409,
      )
    }

    try {
      return await db.transaction(async (tx) => {
        await tx
          .update(fileModel)
          .set({
            status: fileStatuses.enum.uploaded,
            uploadedAt: new Date(),
          })
          .where(
            and(
              eq(fileModel.id, input.fileId),
              eq(fileModel.workspaceId, input.workspaceId),
            ),
          )
        const [row] = await tx
          .insert(importModel)
          .values({
            id: createId(),
            workspaceId: input.workspaceId,
            userId: input.userId,
            fileId: input.fileId,
            type: "products",
            format: fileFormat,
            status: importStatuses.enum.pending,
            meta: input.meta,
          })
          .returning()
        if (!row) {
          throw new Error("Failed to start product import")
        }
        return row
      })
    } catch (error) {
      if (isUniqueViolationError(error, ACTIVE_PRODUCT_IMPORT_CONSTRAINT)) {
        throw new ChatbotXException(
          "A product import is already running",
          "productImportAlreadyRunning",
          409,
        )
      }
      throw error
    }
  }

  /**
   * Validates the uploaded file belongs to this workspace and is a flow
   * import, then marks it uploaded and creates the import row atomically so
   * a queued job can never reference an import row that failed to persist.
   */
  async startFlowImport(input: {
    workspaceId: string
    userId: string | null
    fileId: string
    folderId?: string | null
  }): Promise<
    | { ok: true; importId: string }
    | { ok: false; reason: "fileNotFound" | "notAFlowImport" }
  > {
    const file = await db.query.fileModel.findFirst({
      where: { id: input.fileId, workspaceId: input.workspaceId },
    })
    if (!file) {
      return { ok: false, reason: "fileNotFound" }
    }
    if (
      file.contextType !== fileContextTypes.enum.import ||
      file.subType !== importTypes.enum.flow
    ) {
      return { ok: false, reason: "notAFlowImport" }
    }

    const importId = createId()
    await db.transaction(async (tx) => {
      await tx
        .update(fileModel)
        .set({
          status: fileStatuses.enum.uploaded,
          uploadedAt: new Date(),
        })
        .where(
          and(
            eq(fileModel.id, file.id),
            eq(fileModel.workspaceId, input.workspaceId),
          ),
        )

      await tx.insert(importModel).values({
        id: importId,
        workspaceId: input.workspaceId,
        userId: input.userId,
        fileId: file.id,
        type: importTypes.enum.flow,
        format: "json",
        status: "pending",
        meta: { folderId: input.folderId ?? null },
      })
    })

    return { ok: true, importId }
  }

  async markProcessing(importId: string) {
    await db
      .update(importModel)
      .set({ status: importStatuses.enum.processing })
      .where(eq(importModel.id, importId))
  }

  async fail(
    importId: string,
    /**
     * The thrown value, not a pre-extracted message — a channel error keeps its
     * user-facing detail on the object, and `.message` alone loses it.
     */
    message: unknown,
    counters?: ImportCounters,
    errorSample?: ImportErrorSample[],
  ) {
    await db
      .update(importModel)
      .set({
        status: importStatuses.enum.failed,
        // Shown in the import history, so a raw driver message — which carries
        // the failing SQL and its bound values — must never reach it.
        errorMessage: toPublicErrorMessage(message, GENERIC_IMPORT_FAILURE),
        completedAt: new Date(),
        totalCount: counters?.processed,
        processedCount: counters?.processed,
        successCount: counters?.success,
        failedCount: counters?.failed,
        errorSample,
      })
      .where(eq(importModel.id, importId))
  }

  /**
   * Ends a conversion-events run that failed outside its handler's own error
   * handling, only while the import is still `processing` under this run's
   * `claimToken` (a pending one is left for the recovery sweep, a finished one
   * never changes, one another run took over is theirs).
   */
  async failConversionEventRun(
    importId: string,
    message: string,
    claimToken: string,
  ) {
    await importRepository.failProcessing({
      importId,
      claimToken,
      errorMessage: toPublicErrorMessage(message, GENERIC_IMPORT_FAILURE),
    })
  }

  async flushProgress(input: {
    importId: string
    counters: ImportCounters
    errorSample?: ImportErrorSample[]
    /** Set by a type whose runs own the import (conversion events): only that run writes. */
    claimToken?: string
  }) {
    await db
      .update(importModel)
      .set({
        processedCount: input.counters.processed,
        successCount: input.counters.success,
        failedCount: input.counters.failed,
        errorSample: input.errorSample,
      })
      // Only a run that still owns the import: a late worker never overwrites
      // the counters of one that finished (or cancelled) it, or of the run that
      // took it over.
      .where(
        and(
          eq(importModel.id, input.importId),
          eq(importModel.status, importStatuses.enum.processing),
          input.claimToken
            ? eq(importModel.claimToken, input.claimToken)
            : undefined,
        ),
      )
  }

  async complete(input: {
    importId: string
    counters: ImportCounters
    errorSample: ImportErrorSample[]
    /**
     * A non-failure summary to show on the completed row — e.g. flow import's
     * unresolved-reference warnings. Distinct from the `hiddenErrorCount`
     * message below: that one only fires when `failed > 0`, but a warning can
     * accompany an otherwise fully successful import (`failed: 0`).
     */
    warningMessage?: string
  }) {
    const hiddenErrorCount = Math.max(
      0,
      input.counters.failed - input.errorSample.length,
    )
    // Both parts can be present at once (a caller may report warnings on an
    // import that also had row failures), so they are joined rather than one
    // replacing the other — `??` here would silently drop the failure count.
    const messages = [
      input.warningMessage,
      hiddenErrorCount > 0
        ? `${input.counters.failed} rows failed; showing the first ${input.errorSample.length}`
        : undefined,
    ].filter((message): message is string => Boolean(message))
    await db
      .update(importModel)
      .set({
        status: importStatuses.enum.completed,
        completedAt: new Date(),
        totalCount: input.counters.processed,
        processedCount: input.counters.processed,
        successCount: input.counters.success,
        failedCount: input.counters.failed,
        errorSample: input.errorSample,
        errorMessage: messages.length > 0 ? messages.join(" ") : null,
      })
      .where(eq(importModel.id, input.importId))
  }

  async find(input: {
    workspaceId: string
    id: string
    type: ImportType
    tx?: DatabaseClient
  }) {
    const { workspaceId, id, type, tx = db } = input
    const [result] = await tx
      .select(importListSelection)
      .from(importModel)
      .innerJoin(fileModel, eq(importModel.fileId, fileModel.id))
      .where(
        and(
          eq(importModel.id, id),
          eq(importModel.workspaceId, workspaceId),
          eq(importModel.type, type),
        ),
      )
      .limit(1)
    return result
  }

  async list(input: {
    workspaceId: string
    type?: ImportType
    status?: ImportStatus
    keyword?: string | null
    page?: number
    perPage?: number
    sort?: { id: string; desc: boolean }[]
  }) {
    const keyword = input.keyword?.trim()
    const conditions: SQL[] = [eq(importModel.workspaceId, input.workspaceId)]
    if (input.type) {
      conditions.push(eq(importModel.type, input.type))
    }
    if (input.status) {
      conditions.push(eq(importModel.status, input.status))
    }
    if (keyword) {
      conditions.push(ilike(fileModel.fileName, likeContains(keyword)))
    }
    const where = and(...conditions)
    const pagination = getPaginationWithDefaults(input)
    const orderBy = parseOrderBy(importModel, { sort: input.sort })
    const finalOrderBy = orderBy.length
      ? orderBy
      : [desc(importModel.createdAt)]

    const [data, totalResult] = await Promise.all([
      db
        .select(importListSelection)
        .from(importModel)
        .innerJoin(fileModel, eq(importModel.fileId, fileModel.id))
        .where(where)
        .orderBy(...finalOrderBy)
        .limit(pagination.limit)
        .offset(pagination.offset),
      db
        .select({ value: count() })
        .from(importModel)
        .innerJoin(fileModel, eq(importModel.fileId, fileModel.id))
        .where(where),
    ])
    return {
      data,
      pageCount: Math.ceil((totalResult[0]?.value ?? 0) / pagination.limit),
    }
  }
}

export const importService = new ImportService()
