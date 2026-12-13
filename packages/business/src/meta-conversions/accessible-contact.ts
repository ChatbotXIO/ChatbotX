import { contactService } from "../contact/service"
import { parseContactIdentifier } from "../contact/utils"
import { ChatbotXException } from "../errors"

/** Lets a member-scoped caller refuse a contact it may not see; resolves quietly when allowed. */
export type ContactAccessGuard = (contactId: string) => Promise<void>

/**
 * True when a caller that may not match contacts by email or phone (a member
 * without `emailAndPhone`) names a contact by one: a hit and a miss would
 * differ, so the identifier answers as a miss, before any lookup. A malformed
 * identifier is never refused here: it is a miss on its own.
 */
export function refusesEmailOrPhoneMatch(
  identifier: string,
  canMatchByEmailOrPhone: boolean | undefined,
): boolean {
  if (canMatchByEmailOrPhone !== false) {
    return false
  }
  try {
    const { prefix } = parseContactIdentifier(identifier)
    return prefix === "phone" || prefix === "email"
  } catch (error) {
    if (error instanceof ChatbotXException && error.code === "notFound") {
      return false
    }
    throw error
  }
}

/**
 * The contact id an identifier (`id:…`, `phone:…`, `email:…`) names in the
 * workspace; null when there is none or the caller may not see it. Only "not
 * found" is an answer: any other failure is a failure of the request.
 */
export async function findAccessibleContactId(input: {
  workspaceId: string
  identifier: string
  assertContactAccess?: ContactAccessGuard
  /** False for a caller that may not see email and phone: `phone:`/`email:` then answers as a miss. Default true. */
  canMatchByEmailOrPhone?: boolean
}): Promise<string | null> {
  if (
    refusesEmailOrPhoneMatch(input.identifier, input.canMatchByEmailOrPhone)
  ) {
    return null
  }
  try {
    const id = await contactService.resolveIdByIdentifier({
      workspaceId: input.workspaceId,
      identifier: input.identifier,
    })
    await input.assertContactAccess?.(id)
    return id
  } catch (error) {
    if (error instanceof ChatbotXException && error.code === "notFound") {
      return null
    }
    throw error
  }
}
