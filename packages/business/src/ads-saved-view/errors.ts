import { ChatbotXException } from "../errors"

/** Every failure the saved-view operations throw, by code. */
export const adsSavedViewErrors = {
  notFound: {
    code: "notFound",
    status: 404,
    message: "Saved view not found",
  },
  nameTaken: {
    code: "savedViewNameTaken",
    status: 409,
    message:
      "Another saved view in the same list (shared, or your own) already has this name",
  },
  manageRequired: {
    code: "savedViewManageRequired",
    status: 403,
    message:
      "Only members who manage ads can create, change or delete a shared view",
  },
  incomplete: {
    code: "savedViewIncomplete",
    status: 422,
    message:
      "A new view needs `name`, `visibility` and `config`; a change needs at least one of them",
  },
  changed: {
    code: "savedViewChanged",
    status: 409,
    message:
      "The view was changed by someone else since you read it: read it again and retry",
  },
  personalNeedsMember: {
    code: "savedViewPersonalNeedsMember",
    status: 422,
    message:
      "A personal view belongs to a signed-in member: an API token can only keep shared views",
  },
} as const

export const adsSavedViewException = (
  key: keyof typeof adsSavedViewErrors,
): ChatbotXException => {
  const { code, status, message } = adsSavedViewErrors[key]
  return new ChatbotXException(message, code, status)
}
