import { ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import {
  PLATFORM_AI_USAGE_PAGE_MAX,
  type PlatformAiUsageCursor,
  type PlatformAiUsageFilter,
  type PlatformAiUsageTotals,
  platformAiUsageRepository,
  userRepository,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import { tenantOfScope } from "./credential-service"
import type { AiPlatformScope } from "./types"

/** Daily rows older than this many days are deleted by the purge job. */
export const PLATFORM_AI_USAGE_RETENTION_DAYS = 400
const PURGE_BATCH_SIZE = 5000
const PURGE_MAX_BATCHES = 20
const DAY_MS = 24 * 60 * 60 * 1000

/** `YYYY-MM-DD` of `date` in UTC: the Daily rollup's day. */
export const usageDayOf = (date: Date): string =>
  date.toISOString().slice(0, 10)

/** One Daily row as the admin Usage tab shows it. */
export type PlatformAiUsageRow = {
  day: string
  ownerId: string
  /** `null` when the account no longer exists. */
  ownerEmail: string | null
  workspaceId: string
  /** `null` when the workspace was deleted (the row is kept as a ledger). */
  workspaceName: string | null
  provider: string
  model: string
  calls: number
  inputTokens: number
  outputTokens: number
  audioDurationMs: number
  costMicroUsd: number
  /** Exact numeric string, 3 decimals. */
  creditsCharged: string
}

export type PlatformAiUsagePage = {
  rows: PlatformAiUsageRow[]
  nextCursor: PlatformAiUsageCursor | undefined
}

export type { PlatformAiUsageTotals } from "@chatbotx.io/database/repositories"

/** The Usage screen's filters, as an admin or reseller sends them. */
export type PlatformAiUsageQuery = {
  scope: AiPlatformScope
  from: string
  to: string
  ownerEmail?: string
  workspaceId?: string
  provider?: string
  model?: string
}

const EMPTY_TOTALS: PlatformAiUsageTotals = {
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  audioDurationMs: 0,
  costMicroUsd: 0,
  creditsCharged: "0.000",
}

/** Legacy Daily history, read and purged separately from Charge. */
class AiPlatformUsageService {
  /**
   * One page of the scope's tenant rows in `[from, to]` (`YYYY-MM-DD`,
   * inclusive), newest first, with the owner's email and the workspace name.
   * The tenant comes from the scope (resolved on the server), so a reseller
   * never reads another tenant. `ownerEmail` filters by the account with that
   * email in the tenant; an unknown email returns no rows.
   */
  async listForScope(
    props: PlatformAiUsageQuery & {
      cursor?: PlatformAiUsageCursor
      limit?: number
    },
  ): Promise<PlatformAiUsagePage> {
    const filter = await this.filterOf(props)
    if (!filter) {
      return { rows: [], nextCursor: undefined }
    }

    const page = await platformAiUsageRepository.listForTenant({
      ...filter,
      cursor: props.cursor,
      limit: props.limit ?? PLATFORM_AI_USAGE_PAGE_MAX,
    })

    const [emails, workspaces] = await Promise.all([
      userRepository.listEmails([...new Set(page.rows.map((r) => r.ownerId))]),
      workspaceRepository.listNames([
        ...new Set(page.rows.map((r) => r.workspaceId)),
      ]),
    ])
    const emailOf = new Map(emails.map((u) => [u.id, u.email]))
    const nameOf = new Map(workspaces.map((w) => [w.id, w.name]))

    return {
      rows: page.rows.map((row) => ({
        day: row.day,
        ownerId: row.ownerId,
        ownerEmail: emailOf.get(row.ownerId) ?? null,
        workspaceId: row.workspaceId,
        workspaceName: nameOf.get(row.workspaceId) ?? null,
        provider: row.provider,
        model: row.model,
        calls: row.calls,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        audioDurationMs: row.audioDurationMs,
        costMicroUsd: row.costMicroUsd,
        creditsCharged: row.creditsCharged,
      })),
      nextCursor: page.nextCursor,
    }
  }

  /**
   * Totals (calls, tokens, cost price, credits charged) of the rows
   * `listForScope` would list with the same filters, across all pages.
   */
  async summarizeForScope(
    props: PlatformAiUsageQuery,
  ): Promise<PlatformAiUsageTotals> {
    const filter = await this.filterOf(props)
    if (!filter) {
      return EMPTY_TOTALS
    }
    return await platformAiUsageRepository.summarizeForTenant(filter)
  }

  /**
   * The repository filter of a query: the tenant from the scope, the account
   * email resolved inside that tenant. `undefined` when the email matches no
   * account of the tenant (so nothing can match).
   */
  private async filterOf(
    props: PlatformAiUsageQuery,
  ): Promise<PlatformAiUsageFilter | undefined> {
    const tenantId = tenantOfScope(props.scope)
    let ownerId: string | undefined
    if (props.ownerEmail) {
      const email = props.ownerEmail.trim().toLowerCase()
      ownerId = (await userRepository.findIdByEmail({ tenantId, email }))?.id
      if (!ownerId && props.scope.kind === "reseller") {
        const root = await userRepository.findIdByEmail({
          tenantId: ROOT_TENANT_ID,
          id: props.scope.userId,
          email,
        })
        if (root?.id === props.scope.userId) {
          ownerId = root.id
        }
      }
      if (!ownerId) {
        return
      }
    }
    return {
      tenantId,
      from: props.from,
      to: props.to,
      ownerId,
      workspaceId: props.workspaceId,
      provider: props.provider,
      model: props.model,
    }
  }

  /**
   * Deletes rows older than 400 days in bounded batches (5,000 rows, at most
   * 20 batches a run). Safe to run again: `done` is false when older rows
   * remain for the next run.
   */
  async purgeExpired(
    now: Date = new Date(),
  ): Promise<{ deleted: number; batches: number; done: boolean }> {
    const beforeDay = usageDayOf(
      new Date(now.getTime() - PLATFORM_AI_USAGE_RETENTION_DAYS * DAY_MS),
    )
    return await platformAiUsageRepository.deleteBefore({
      beforeDay,
      batchSize: PURGE_BATCH_SIZE,
      maxBatches: PURGE_MAX_BATCHES,
    })
  }
}

export const aiPlatformUsageService = new AiPlatformUsageService()
