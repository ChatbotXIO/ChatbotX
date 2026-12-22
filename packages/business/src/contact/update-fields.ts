import { db } from "@chatbotx.io/database/client"
import {
  type FillableContactKey,
  fillableContactKeys,
  genderTypes,
} from "@chatbotx.io/database/partials"
import type { ContactModel } from "@chatbotx.io/database/types"
import { isNumericId } from "@chatbotx.io/utils"
import { dispatchAuditRecord } from "../audit/dispatcher"
import { contactCustomFieldService } from "../contact-custom-field/service"
import { contactInboxService } from "../contact-inbox/service"
import { normalizeLanguage, normalizeStoredTimezone } from "../contact-locale"
import { customFieldService } from "../custom-field/service"
import {
  type ContactInfoProvenance,
  emitContactInfoChangeEvents,
} from "./contact-info-changes"
import { assertMayWriteEmailAndPhone } from "./email-phone-write-guard"
import { type ContactAccessScope, contactService } from "./service"
import { resolveFullNameWrite } from "./utils"

const contactInboxIdField = "contactInboxId"
const clientTimezoneField = "clientTimezone"
/**
 * The full name as written, `""` clearing it: not a fillable key, it has its
 * own change rule below. Callers send it as `fullName`, the name every reader
 * and the public API use; a `displayName` key is not a field and is ignored
 * like any other unknown key.
 */
const fullNameField = "fullName"

export const updateFieldsAndCustomFields = async (
  ctx: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
    /** `false` for a member without `emailAndPhone`; omitted means unscoped. */
    canViewEmailAndPhone?: boolean
  },
  parsedInput: Record<string, string>,
  /** Where a phone or email in `parsedInput` came from. */
  provenance: ContactInfoProvenance,
): Promise<ContactModel> => {
  const existingContact = await contactService.findByIdOrFail({
    workspaceId: ctx.workspaceId,
    id: ctx.id,
    accessScope: ctx.accessScope,
  })

  // Prepare data
  const submittedContactFields: Partial<ContactModel> = {}
  const contactFields: Partial<ContactModel> = {}
  const candidateCustomFieldValues: Record<string, string> = {}
  const submittedFullName = parsedInput[fullNameField]
  const contactInboxId = parsedInput[contactInboxIdField]
  const clientTimezone = parsedInput[clientTimezoneField]
  const language = normalizeLanguage(parsedInput.language)

  for (const [key, value] of Object.entries(parsedInput)) {
    if (
      key === contactInboxIdField ||
      key === "language" ||
      key === clientTimezoneField ||
      key === fullNameField
    ) {
      continue
    }

    if (fillableContactKeys.includes(key as FillableContactKey)) {
      assignContactFieldValue(
        submittedContactFields,
        key as FillableContactKey,
        value,
      )
    } else if (isNumericId(key)) {
      // Not a fillable contact key — only a numeric key can be a custom
      // field id; `writeValues` re-validates the id against the workspace
      // below, so this is just a cheap pre-filter, not the source of truth.
      candidateCustomFieldValues[key] = value
    }
  }

  const candidateCustomFieldIds = Object.keys(candidateCustomFieldValues)
  const matchedCustomFields =
    candidateCustomFieldIds.length > 0
      ? await customFieldService.findManyByIds({
          workspaceId: ctx.workspaceId,
          ids: candidateCustomFieldIds,
        })
      : []
  const matchedCustomFieldIds = new Set(
    matchedCustomFields.map((field) => field.id),
  )
  const customFields: Record<string, string> = {}
  for (const [key, value] of Object.entries(candidateCustomFieldValues)) {
    if (matchedCustomFieldIds.has(key)) {
      customFields[key] = value
    }
  }

  assertMayWriteEmailAndPhone({
    canViewEmailAndPhone: ctx.canViewEmailAndPhone,
    submitted: submittedContactFields,
    mode: "update",
  })

  // An explicit clear of an already-empty phone still has to reach the write
  // core so it can record the intent (`phoneNumberClearedAt`); it changes no
  // value, so it emits no event.
  const isUnmarkedPhoneClear = (key: FillableContactKey, value: unknown) =>
    key === "phoneNumber" &&
    provenance === "operatorEntered" &&
    typeof value === "string" &&
    value.trim() === "" &&
    !existingContact.phoneNumber &&
    !existingContact.phoneNumberClearedAt

  for (const [key, value] of Object.entries(submittedContactFields) as [
    FillableContactKey,
    ContactModel[FillableContactKey],
  ][]) {
    if (value !== existingContact[key] || isUnmarkedPhoneClear(key, value)) {
      contactFields[key] = value
    }
  }

  if (submittedFullName !== undefined) {
    Object.assign(
      contactFields,
      resolveFullNameWrite({
        submittedFullName,
        existing: existingContact,
        hasChangedPart:
          "firstName" in contactFields || "lastName" in contactFields,
        hasOtherWrite: Object.keys(contactFields).length > 0,
      }),
    )
  }

  const hasCustomFields = Object.keys(customFields).length > 0
  const shouldUpdateContactFields = Object.keys(contactFields).length > 0

  let shouldUpdateLanguage = false
  if (contactInboxId && language) {
    const contactInbox = await contactInboxService.findByUncached({
      where: { id: contactInboxId, contactId: ctx.id },
    })
    shouldUpdateLanguage = contactInbox
      ? language !== contactInbox.language
      : false
  }

  if (!(shouldUpdateContactFields || shouldUpdateLanguage || hasCustomFields)) {
    return existingContact
  }

  // What a caller shows afterwards: the written row (its `fullName` is computed
  // by the database), or the contact as it was when only language or custom
  // fields changed.
  let storedContact = existingContact
  const afterCommit: Array<() => Promise<void>> = []
  const customFieldChanges = await db.transaction(async (tx) => {
    if (shouldUpdateContactFields) {
      storedContact = await contactService.updateWithInfo(
        ctx,
        contactFields,
        provenance,
        tx,
        (callback) => afterCommit.push(callback),
      )
    }

    if (shouldUpdateLanguage && contactInboxId && language) {
      await contactInboxService.updateLanguage({
        tx,
        workspaceId: ctx.workspaceId,
        contactId: ctx.id,
        contactInboxId,
        language,
      })
    }

    if (!hasCustomFields) {
      return []
    }

    return await contactCustomFieldService.setValuesInTransaction(
      {
        workspaceId: ctx.workspaceId,
        contactId: ctx.id,
        fields: Object.entries(customFields).map(([customFieldId, value]) => ({
          customFieldId,
          value,
        })),
        sourceTimezone: clientTimezone,
      },
      tx,
    )
  })

  for (const callback of afterCommit) {
    await callback()
  }

  const hasRealChange =
    shouldUpdateContactFields ||
    shouldUpdateLanguage ||
    customFieldChanges.length > 0

  if (!hasRealChange) {
    return storedContact
  }

  await dispatchAuditRecord({
    workspaceId: ctx.workspaceId,
    action: "update",
    detail: `updated a contact (#${ctx.id})`,
  })

  if (shouldUpdateContactFields) {
    await emitContactInfoChangeEvents(
      ctx.workspaceId,
      ctx.id,
      existingContact,
      {
        phoneNumber: contactFields.phoneNumber ?? existingContact.phoneNumber,
        email: contactFields.email ?? existingContact.email,
      },
    )
  }

  // Emit custom-field change events only after the transaction commits: the
  // trigger worker re-reads the value from the DB, so a mid-transaction emit
  // could surface uncommitted or rolled-back data.
  if (customFieldChanges.length > 0) {
    await contactCustomFieldService.emitCustomFieldChanges({
      workspaceId: ctx.workspaceId,
      contactId: ctx.id,
      changes: customFieldChanges,
    })
  }

  return storedContact
}

const assignContactFieldValue = (
  contactFields: Partial<ContactModel>,
  key: FillableContactKey,
  value: string,
) => {
  switch (key) {
    case "phoneNumber":
      contactFields.phoneNumber = value
      break
    case "email":
      contactFields.email = value
      break
    case "firstName":
      contactFields.firstName = value
      break
    case "lastName":
      contactFields.lastName = value
      break
    case "gender": {
      const parsedGender = genderTypes.safeParse(value)
      if (parsedGender.success) {
        contactFields.gender = parsedGender.data
      }
      break
    }
    case "timezone":
      contactFields.timezone = normalizeStoredTimezone(value) ?? value
      break
    default: {
      const exhaustiveKey: never = key
      return exhaustiveKey
    }
  }
}
