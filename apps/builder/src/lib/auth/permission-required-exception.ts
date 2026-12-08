import { ChatbotXException } from "@chatbotx.io/business/errors"
import { getTranslations } from "next-intl/server"

/** The 403 every server action throws when the member lacks a permission. */
export async function permissionRequiredException(): Promise<ChatbotXException> {
  const t = await getTranslations()
  return new ChatbotXException(
    t("errors.permissionRequired"),
    "permissionRequired",
    403,
  )
}
