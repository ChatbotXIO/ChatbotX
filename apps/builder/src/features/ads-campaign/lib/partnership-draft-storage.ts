import { z } from "zod"

/**
 * What a person typed in the partnership ad dialog, kept in the browser (per
 * workspace and Instagram channel) so the reconnect that grants one more
 * permission does not lose it. Only the final create goes to the server (no
 * server-side draft); its `idempotencyKey` makes that create idempotent.
 */
export const partnershipDraftSchema = z.object({
  /** Idempotency key of this draft: a resend of the same request never creates a second ad. */
  idempotencyKey: z.string(),
  adAccountId: z.string(),
  name: z.string(),
  contentId: z.string(),
  /** In the ad account's currency as the seller types it (50000 VND, 10.5 USD); empty until typed. The server converts it to Meta's minor units. */
  dailyBudgetAmount: z.number().optional(),
  /**
   * A draft saved before the budget was typed as an amount held Meta minor
   * units. They are kept here until the ad account's currency is known, then
   * become `dailyBudgetAmount` (`useLegacyPartnershipBudget`).
   */
  legacyBudgetMinorUnits: z.number().optional(),
  countries: z.array(z.string()),
})
export type PartnershipDraft = z.infer<typeof partnershipDraftSchema>

/** The shape saved before the budget became an amount: everything but the budget field. */
const legacyDraftSchema = partnershipDraftSchema
  .omit({ dailyBudgetAmount: true })
  .extend({ dailyBudgetMinorUnits: z.number() })

/**
 * A saved draft in either shape, read as the current one; the post, name,
 * countries and idempotency key are kept. The legacy shape is tried first,
 * because the current schema would strip its budget.
 */
const savedDraftSchema = z.union([
  legacyDraftSchema.transform(
    ({ dailyBudgetMinorUnits, ...rest }): PartnershipDraft => ({
      ...rest,
      legacyBudgetMinorUnits: dailyBudgetMinorUnits,
    }),
  ),
  partnershipDraftSchema,
])

export function newPartnershipDraft(): PartnershipDraft {
  return {
    idempotencyKey: crypto.randomUUID(),
    adAccountId: "",
    name: "",
    contentId: "",
    countries: [],
  }
}

const storageKey = (input: { workspaceId: string; integrationId: string }) =>
  `partnershipAdDraft:${input.workspaceId}:${input.integrationId}`

/** The saved draft, or a new one when none is saved or storage is unavailable or holds something else. */
export function loadPartnershipDraft(input: {
  workspaceId: string
  integrationId: string
}): PartnershipDraft {
  try {
    const raw = window.sessionStorage.getItem(storageKey(input))
    const parsed = raw ? savedDraftSchema.safeParse(JSON.parse(raw)) : undefined
    return parsed?.success ? parsed.data : newPartnershipDraft()
  } catch {
    return newPartnershipDraft()
  }
}

export function savePartnershipDraft(
  input: { workspaceId: string; integrationId: string },
  draft: PartnershipDraft,
): void {
  try {
    window.sessionStorage.setItem(storageKey(input), JSON.stringify(draft))
  } catch {
    // Storage unavailable (private mode, quota): the draft is a convenience.
  }
}

export function clearPartnershipDraft(input: {
  workspaceId: string
  integrationId: string
}): void {
  try {
    window.sessionStorage.removeItem(storageKey(input))
  } catch {
    // Nothing saved to clear.
  }
}
