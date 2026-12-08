import { Queue } from "bullmq"
import {
  defaultJobOptions,
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"

/**
 * Cross-repo contract queue. The OSS app produces `publishEntitlements` jobs
 * (e.g. on sign-up); the enterprise `quota-worker` consumes them and reconciles
 * the user's entitlement snapshot. Cloud sign-up may already have an
 * OSS-stamped bootstrap trial row, which the worker overwrites and re-anchors.
 * The contract is the queue NAME + job shape only — no enterprise package is
 * imported into OSS.
 */
export const QuotaJobAction = {
  publishEntitlements: "publishEntitlements",
  // Reconcile every user's entitlement snapshot — produced by the enterprise
  // admin after a default-plan change (existing users hold a UserQuota row, so
  // the default-plan snapshot alone never reaches them). Consumed by the
  // enterprise quota-worker, which runs the backfill loop.
  backfillDefaultPlan: "backfillDefaultPlan",
  // Reconcile only one tenant's users — produced by the enterprise portal when a
  // reseller changes their tenant's default plan. Scopes the backfill to that
  // reseller's sub-accounts instead of every user.
  backfillTenantDefaultPlan: "backfillTenantDefaultPlan",
  // Cross-repo contract: the enterprise admin produces this after a plan edit
  // and the private quota-worker synchronizes feature-only quota columns.
  syncPlanFeatureFlags: "syncPlanFeatureFlags",
  // Cross-repo contract: the OSS app produces this when a user asks for account
  // deletion (and again on each purge attempt until it is done). The private
  // quota-worker cancels the user's subscription immediately, without refund.
  // It stamps `User.billingClosedAt` (which the cloud purge waits for) only on
  // a job with `purgeDue: true`, sent by the purge gate once the purge is due,
  // so a subscription created during the grace period is canceled too. The
  // request-time job cancels only. Enqueued with jobId `closeBilling-<userId>`.
  closeBillingForDeletedUser: "closeBillingForDeletedUser",
} as const

export type QuotaJobPublishEntitlements = {
  type: typeof QuotaJobAction.publishEntitlements
  data: { userId: string }
}

export type QuotaJobBackfillDefaultPlan = {
  type: typeof QuotaJobAction.backfillDefaultPlan
  data: Record<string, never>
}

export type QuotaJobBackfillTenantDefaultPlan = {
  type: typeof QuotaJobAction.backfillTenantDefaultPlan
  data: { tenantId: string }
}

export type QuotaJobSyncPlanFeatureFlags = {
  type: typeof QuotaJobAction.syncPlanFeatureFlags
  data: { planId: string }
}

export type QuotaJobCloseBillingForDeletedUser = {
  type: typeof QuotaJobAction.closeBillingForDeletedUser
  // Set only by the purge gate. The gate postpones `scheduledDeletionAt`
  // right after enqueuing, so the worker must not infer "due" from it.
  data: { userId: string; purgeDue?: boolean }
}

export type QuotaJobData =
  | QuotaJobPublishEntitlements
  | QuotaJobBackfillDefaultPlan
  | QuotaJobBackfillTenantDefaultPlan
  | QuotaJobSyncPlanFeatureFlags
  | QuotaJobCloseBillingForDeletedUser

export const quotaQueue = isNoRedisEnv()
  ? fakeQueue
  : new Queue<QuotaJobData>(queueNames.enum.quota, {
      connection: getQueueConnection(queueNames.enum.quota),
      defaultJobOptions,
    })
