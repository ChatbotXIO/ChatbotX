import { ORPCError } from "@orpc/client"

/** The codes the saved-view procedures answer, each with its own message. */
const ERROR_KEY_BY_CODE = {
  savedViewNameTaken: "ads.campaigns.views.errors.nameTaken",
  savedViewManageRequired: "ads.campaigns.views.errors.manageRequired",
  savedViewChanged: "ads.campaigns.views.errors.changed",
  notFound: "ads.campaigns.views.errors.notFound",
} as const

type KnownCode = keyof typeof ERROR_KEY_BY_CODE

const isKnownCode = (code: string): code is KnownCode =>
  Object.hasOwn(ERROR_KEY_BY_CODE, code)

/** The translation key for a failed saved-view call: its own message for a known code, else the generic one. */
export const savedViewErrorKey = (
  error: unknown,
):
  | (typeof ERROR_KEY_BY_CODE)[KnownCode]
  | "ads.campaigns.views.errors.generic" =>
  error instanceof ORPCError && isKnownCode(error.code)
    ? ERROR_KEY_BY_CODE[error.code]
    : "ads.campaigns.views.errors.generic"
