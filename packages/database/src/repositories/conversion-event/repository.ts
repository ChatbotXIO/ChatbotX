import { conversionEventBackfillMethods } from "./backfill"
import { conversionEventFunnelMethods } from "./funnel"
import { conversionEventHistoryMethods } from "./history"
import { conversionEventInFlightMethods } from "./in-flight"
import { conversionEventLabelMethods } from "./labels"

export { ruleLastSentQuery, ruleSkipReasonsQuery } from "./funnel"
export * from "./types"

export const conversionEventRepository = {
  ...conversionEventHistoryMethods,
  ...conversionEventLabelMethods,
  ...conversionEventInFlightMethods,
  ...conversionEventFunnelMethods,
  ...conversionEventBackfillMethods,
}
