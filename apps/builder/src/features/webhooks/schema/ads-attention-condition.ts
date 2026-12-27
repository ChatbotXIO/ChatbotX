import {
  adsAttentionConditionValueSchema,
  WEBHOOK_ADS_ATTENTION_CONDITION_TYPE,
} from "@chatbotx.io/database/partials"
import z from "zod"
import {
  adsAttentionConditionDoc,
  CONDITION_ID_DESCRIPTION,
  withConditionDocs,
} from "../../conditions/schema/docs"

/**
 * The webhook-only condition for ads attention events. Like `messages`, not
 * part of `allConditions` (triggers cannot listen to it).
 */
export const adsAttentionCondition = withConditionDocs(
  z.object({
    id: z.string().optional().describe(CONDITION_ID_DESCRIPTION),
    type: z
      .literal(WEBHOOK_ADS_ATTENTION_CONDITION_TYPE)
      .describe('Condition type "adsAttention".'),
    value: adsAttentionConditionValueSchema.describe(
      'Which ads attention events to send (items of `ads.listAttention`). `events`: "opened" (`attention_opened`) and/or "resolved" (`attention_resolved`). Each scope is explicit: "all" covers every value, including networks, ad accounts and kinds added later (its list must be empty); "selected" covers only the listed ones (at least one, unique). `networks`: "meta", "google", "tiktok". `accounts`: up to 500 `{network, adAccountId}` the workspace knows (from `ads.listAttention` or the ad inventory), each inside the selected networks when `networkScope` is "selected". `kinds`: accountUnavailable, billingWarning, paymentBlocker, rejected, deliveryIssue, reconnect, syncFailing. Recipients are fixed when a transition is written: later edits never change who receives it, and a new condition receives no older transition. Storms: per ad account at most 20 openings are sent alone per 5 minutes; the rest, and rejected/deliveryIssue openings hidden by an open accountUnavailable/reconnect item of the account, arrive in one `attention_summary` (list its transitions with `webhooks.listAttentionSummaryEvents`). A webhook has at most one adsAttention condition.',
    ),
  }),
  WEBHOOK_ADS_ATTENTION_CONDITION_TYPE,
  adsAttentionConditionDoc,
)
