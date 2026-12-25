export const MAX_PARTNERSHIP_AD_NAME_LENGTH = 120

/** The ad's name when the seller left it empty: the creator and the day, e.g. "Hợp tác @shop 25/12" (day/month, as sellers write dates in a name). */
export function defaultPartnershipAdName(input: {
  creator: string
  now?: Date
  /** `adsCampaign.partnership.defaultName` with its `{creator}` and `{date}` filled in. */
  translate: (values: { creator: string; date: string }) => string
}): string {
  const now = input.now ?? new Date()
  const date = `${String(now.getDate()).padStart(2, "0")}/${String(now.getMonth() + 1).padStart(2, "0")}`
  return input
    .translate({ creator: input.creator, date })
    .slice(0, MAX_PARTNERSHIP_AD_NAME_LENGTH)
}
