import { useQueryStates } from "nuqs"
import { dayRangeToBounds } from "../lib/lead-view"
import { adsLeadsParsers } from "../schema/ads-leads-search-params"

/** The leads tab's URL state and what it asks the list (and the export) for. */
export function useAdsLeadFilters() {
  const [params, setParams] = useQueryStates(adsLeadsParsers, {
    clearOnDefault: true,
  })
  const { network, status, formId, from, to, test } = params
  const filters = {
    network: network ?? undefined,
    status: status ? [status] : undefined,
    formId: formId ?? undefined,
    isTest: test ? true : undefined,
    ...dayRangeToBounds({ from, to }),
  }
  const activeCount = [network, status, formId, from, to, test].filter(
    Boolean,
  ).length
  return { params, setParams, filters, activeCount }
}
