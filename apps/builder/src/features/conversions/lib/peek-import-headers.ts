import { suggestConversionEventImportColumnMap } from "@chatbotx.io/business/import"
import { peekImportHeadersForApi } from "@/features/import/lib/peek-import-headers-for-api"

/** The headers of an uploaded conversion file and the columns recognised by name: one read for the public route and the wizard. */
export async function peekConversionImportHeaders(input: {
  workspaceId: string
  fileId: string
}) {
  const headers = await peekImportHeadersForApi({
    ...input,
    type: "conversionEvents",
  })
  return {
    headers,
    suggestedColumnMap: suggestConversionEventImportColumnMap(headers),
  }
}
