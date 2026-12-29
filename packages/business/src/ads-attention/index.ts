import { checkAdAccount } from "./account-check"
import { listAttention } from "./list"
import { maintainAdsAttention } from "./maintenance"
import { scanAdsAttentionHealth } from "./scanner"
import { dispatchAdsAttentionWebhooks } from "./webhook-dispatch"

export * from "./errors"
export * from "./schema"
export * from "./webhook-payload"

export const adsAttentionService = {
  scanHealth: scanAdsAttentionHealth,
  maintain: maintainAdsAttention,
  list: listAttention,
  checkAdAccount,
  dispatchWebhooks: dispatchAdsAttentionWebhooks,
}
