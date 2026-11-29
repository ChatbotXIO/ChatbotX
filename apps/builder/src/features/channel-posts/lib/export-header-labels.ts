import type { ChannelPostExportColumn } from "@chatbotx.io/business"
import type { Locale } from "@chatbotx.io/utils/ui-locale"
import { getTranslations } from "next-intl/server"

/**
 * The translated header names of the given export columns, in order. The text
 * comes from the builder's own messages by column key: a caller never sends
 * header text, so a header cannot carry anything the product did not write.
 * Server code only (it reads the message catalog).
 */
export const exportHeaderLabels = async (
  columns: readonly ChannelPostExportColumn[],
  locale: Locale,
): Promise<string[]> => {
  const t = await getTranslations({ locale, namespace: "posts.export.columns" })
  return columns.map((column) => t(column))
}
