import { contactEmailAndPhoneForbiddenException } from "../errors"

type EmailAndPhone = {
  email?: string | null
  phoneNumber?: string | null
}

/**
 * Rejects a write of a contact's email or phone by a caller who may not see
 * them (`canViewEmailAndPhone === false`). `undefined` means the caller is not
 * member-scoped (workspace token, worker), which is always allowed.
 *
 * On an update (`mode: "update"`) ANY submitted `email`/`phoneNumber` key is
 * rejected, whatever its value: comparing to the stored value would let the
 * 204/403 answer confirm a guess, or reveal that a value exists (`""`). A
 * restricted member's forms never send those keys. On create (`mode:
 * "create"`) there is nothing stored to protect, so only a non-empty value is a write.
 */
export const assertMayWriteEmailAndPhone = ({
  canViewEmailAndPhone,
  submitted,
  mode,
}: {
  canViewEmailAndPhone: boolean | undefined
  submitted: EmailAndPhone
  mode: "create" | "update"
}): void => {
  if (canViewEmailAndPhone !== false) {
    return
  }
  const isWrite = (value: string | null | undefined) =>
    mode === "update" ? value !== undefined : Boolean(value)
  if (isWrite(submitted.email) || isWrite(submitted.phoneNumber)) {
    throw contactEmailAndPhoneForbiddenException()
  }
}
