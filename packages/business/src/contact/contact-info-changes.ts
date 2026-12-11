import type { ContactInfoType } from "@chatbotx.io/database/partials"
import type { ContactModel } from "@chatbotx.io/database/types"
import { emitContactInfoUpdated } from "@chatbotx.io/events"

export type ContactInfoSnapshot = Pick<ContactModel, "phoneNumber" | "email">

export type ContactInfoChange = {
  infoType: ContactInfoType
  oldValue: string | null
  newValue: string
}

/**
 * Where a phone or email written to a contact came from. Every write of those
 * columns through the contact service passes one; only a value the customer
 * gave, or a member entered, is a `contactInfoProvided` occurrence. A sync from
 * the channel provider and an erasure are not, and bulk imports and a contact's
 * first insert never reach the service's write core.
 */
export const contactInfoProvenanceFiresOccurrence = {
  customerProvided: true,
  operatorEntered: true,
  providerSynced: false,
  erased: false,
} as const satisfies Record<string, boolean>

export type ContactInfoProvenance =
  keyof typeof contactInfoProvenanceFiresOccurrence

/**
 * The `phoneNumberClearedAt` change a phone write implies, derived from the
 * submitted patch and where it came from, not from the stored diff: an
 * erasure of a phone that was already empty still expresses intent. A member or
 * API clear (or an erasure) marks the clear; a member or API non-empty phone
 * lifts it; customer and provider writes and an omitted phone leave it alone.
 */
export function phoneClearMarkerPatch(
  phoneNumber: string | null | undefined,
  provenance: ContactInfoProvenance | null,
): { phoneNumberClearedAt?: Date | null } {
  if (phoneNumber === undefined) {
    return {}
  }
  if (provenance !== "operatorEntered" && provenance !== "erased") {
    return {}
  }
  if (!phoneNumber?.trim()) {
    return { phoneNumberClearedAt: new Date() }
  }
  return provenance === "operatorEntered" ? { phoneNumberClearedAt: null } : {}
}

const CONTACT_INFO_SOURCES = [
  { infoType: "phone", column: "phoneNumber" },
  { infoType: "email", column: "email" },
] as const satisfies ReadonlyArray<{
  infoType: ContactInfoType
  column: keyof ContactInfoSnapshot
}>

const normalizeContactInfoValue = (
  value: string | null | undefined,
): string | null => value?.trim() || null

/**
 * Diffs the contact-info columns between two contact snapshots. Only fields
 * that gained or changed to a non-empty value count as updated — clearing a
 * value is not a `contactInfoUpdated` event.
 */
export function collectContactInfoChanges(
  before: ContactInfoSnapshot,
  after: ContactInfoSnapshot,
): ContactInfoChange[] {
  const changes: ContactInfoChange[] = []

  for (const { infoType, column } of CONTACT_INFO_SOURCES) {
    const oldValue = normalizeContactInfoValue(before[column])
    const newValue = normalizeContactInfoValue(after[column])

    if (newValue && newValue !== oldValue) {
      changes.push({ infoType, oldValue, newValue })
    }
  }

  return changes
}

/**
 * Emits one `contactInfoUpdated` event per phone/email value that changed
 * between two contact snapshots. Emitters swallow and log their own failures,
 * so callers on hot write paths can await this without extra error handling.
 */
export async function emitContactInfoChangeEvents(
  workspaceId: string,
  contactId: string,
  before: ContactInfoSnapshot,
  after: ContactInfoSnapshot,
): Promise<void> {
  const changes = collectContactInfoChanges(before, after)
  await Promise.all(
    changes.map(({ infoType, oldValue, newValue }) =>
      emitContactInfoUpdated(
        workspaceId,
        contactId,
        infoType,
        oldValue,
        newValue,
      ),
    ),
  )
}
