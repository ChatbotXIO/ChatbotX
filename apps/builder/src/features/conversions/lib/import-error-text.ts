import { conversionImportRowCodes } from "@chatbotx.io/business/meta-conversions/import-error-table"
import type { useTranslations } from "next-intl"
import type { z } from "zod"
import type { contactImportPublicResource } from "@/features/import/schema/public"

type Translator = ReturnType<typeof useTranslations>

/** A failed row as the import stores it: the stable `code`, and the English `reason` kept for API callers. */
export type ImportErrorRow = z.infer<
  typeof contactImportPublicResource
>["errorSample"][number]

const isRowCode = (code: string | undefined): code is string =>
  code !== undefined && conversionImportRowCodes.includes(code)

/** The key of the sentence that explains a row code in the member's language. */
export const importErrorCodeKey = (code: string): string =>
  `conversions.imports.errorCodes.${code}`

/**
 * What a failed row reads as: its code in the member's language, or the server's
 * English reason for a code this build does not know (a newer server).
 */
export const importErrorText = (
  t: Translator,
  error: ImportErrorRow,
): string =>
  isRowCode(error.code) ? t(importErrorCodeKey(error.code)) : error.reason
