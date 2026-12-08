import { contactService } from "../contact/service"
import { ChatbotXException } from "../errors"

/** Lets a member-scoped caller refuse a contact it may not see; resolves quietly when allowed. */
export type ContactAccessGuard = (contactId: string) => Promise<void>

/**
 * The contact id an identifier (`id:…`, `phone:…`, `email:…`) names in the
 * workspace; null when there is none or the caller may not see it. Only "not
 * found" is an answer: any other failure is a failure of the request.
 */
export async function findAccessibleContactId(input: {
  workspaceId: string
  identifier: string
  assertContactAccess?: ContactAccessGuard
}): Promise<string | null> {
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
