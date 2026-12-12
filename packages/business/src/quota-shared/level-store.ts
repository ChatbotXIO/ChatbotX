import type { UserQuotaModel } from "@chatbotx.io/database/types"
import type { QuotaMetric } from "./live-counter-store"

/**
 * The limit / usage / period columns enforcement reads off a quota row. A
 * `UserQuota` row has them natively; the deployment level builds one from its
 * usage row plus the signed license limits.
 */
export type QuotaRow = Pick<
  UserQuotaModel,
  `${QuotaMetric}Limit` | `${QuotaMetric}Used` | "periodStart" | "periodEnd"
>

/** Which workspaces a team-member count covers. `pool` = a reseller owner's tenant plus the root workspaces they own. */
export type TeamMemberScope =
  | { ownerId: string }
  | { tenantId: string }
  | { pool: { ownerId: string; tenantId: string } }
  /** Every workspace on the deployment (enterprise license pool). */
  | { deployment: true }

/**
 * One quota level as enforcement sees it (D9 of the deployment-quota plan):
 * a per-user `UserQuota` row or the enterprise deployment row. Enforcement
 * only ever talks to a level through this API, so it never needs to know
 * which table backs it.
 */
export interface QuotaLevelStore {
  admit(metric: QuotaMetric, quota: QuotaRow | null): Promise<number | null>
  commitAdmission(metric: QuotaMetric): Promise<void>
  consume(metric: QuotaMetric): Promise<void>
  getQuota(): Promise<QuotaRow | null>
  /**
   * Slots left for `metric` (`null` = unlimited). Pass `preloadedQuota` (the
   * result of {@link getQuota}, `null` included) to skip re-reading the row.
   */
  getRemainingSlots(
    metric: QuotaMetric,
    preloadedQuota?: QuotaRow | null,
  ): Promise<number | null>
  hasCapacity(metric: QuotaMetric): Promise<boolean>
  /** Scope id: a user id, or `"deployment"`. */
  readonly id: string
  incrementBy(metric: QuotaMetric, count: number): Promise<void>
  isLimitReached(metric: QuotaMetric): Promise<boolean>
  isTeamMemberLimitReached(
    scope: TeamMemberScope,
    additionalCount?: number,
  ): Promise<boolean>
  releaseBy(metric: QuotaMetric, count: number): Promise<void>
  revokeAdmission(metric: QuotaMetric): Promise<void>
}

/** `{ limit, used }` of one metric on a quota row (`null` row → unlimited/unused). */
export const readQuotaMetric = (
  quota: QuotaRow | null,
  metric: QuotaMetric,
): { limit: number | null; used: number } => {
  if (!quota) {
    return { limit: null, used: 0 }
  }
  return { limit: quota[`${metric}Limit`], used: quota[`${metric}Used`] }
}
