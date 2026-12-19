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
  dailyBudgetMinorUnits: z.number(),
  countries: z.array(z.string()),
})
export type PartnershipDraft = z.infer<typeof partnershipDraftSchema>

export function newPartnershipDraft(): PartnershipDraft {
  return {
    idempotencyKey: crypto.randomUUID(),
    adAccountId: "",
    name: "",
    contentId: "",
    dailyBudgetMinorUnits: 0,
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
    const parsed = raw
      ? partnershipDraftSchema.safeParse(JSON.parse(raw))
      : undefined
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
